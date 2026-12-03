import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { IdentityService } from '../identity/identity.service';
import { CoreAiPrice, CoreTokenPackage, CoreWallet, CoreWalletEntry, WalletEntryKind } from './wallet.entities';

const DEFAULT_PRICES: Record<string, number> = { receiptScan: 3, interpreterTurn: 5, textTranslation: 1, tripPlan: 8 };
const MAX_AMOUNT = 1_000_000;

export type WalletBalance = { subject: string; availableTokens: number };
export type WalletChange = WalletBalance & { entryId: string; replayed: boolean };

/**
 * Shared token wallet (MySQL). Every change is one transaction that updates the balance with a
 * conditional UPDATE (no overdraft under concurrency) and appends a ledger entry. Requests with an
 * idempotency key are applied at most once per platform; a retry returns the original result.
 */
@Injectable()
export class WalletService implements OnModuleInit {
  constructor(
    private readonly dataSource: DataSource,
    private readonly identity: IdentityService,
    @InjectRepository(CoreWallet) private readonly wallets: Repository<CoreWallet>,
    @InjectRepository(CoreWalletEntry) private readonly entries: Repository<CoreWalletEntry>,
    @InjectRepository(CoreAiPrice) private readonly prices: Repository<CoreAiPrice>,
    @InjectRepository(CoreTokenPackage) private readonly packages: Repository<CoreTokenPackage>,
  ) {}

  async onModuleInit() {
    for (const [service, tokenCost] of Object.entries(DEFAULT_PRICES)) {
      await this.prices.createQueryBuilder().insert().into(CoreAiPrice).values({ service, tokenCost }).orIgnore().execute();
    }
  }

  async balance(client: string, subject: string): Promise<WalletBalance> {
    await this.assertLinked(client, subject);
    const wallet = await this.wallets.findOneBy({ subject });
    return { subject, availableTokens: wallet?.balance ?? 0 };
  }

  async ledger(client: string, subject: string, limit = 50) {
    const balance = await this.balance(client, subject);
    const entries = await this.entries.find({ where: { subject }, order: { createdAt: 'DESC' }, take: Math.min(Math.max(limit, 1), 200) });
    return { ...balance, entries: entries.map(({ id, kind, delta, balanceAfter, reason, source, createdAt }) => ({ id, kind, delta, balanceAfter, reason, source, at: createdAt })) };
  }

  /** Credits purchased or granted tokens. */
  grant(client: string, subject: string, amount: number, reason: string, idempotencyKey?: string) {
    return this.change(client, subject, 'grant', this.amount(amount), reason, idempotencyKey);
  }

  /** Debits tokens; 402 with the required and available amounts when the balance is too low. */
  spend(client: string, subject: string, amount: number, reason: string, idempotencyKey?: string) {
    return this.change(client, subject, 'spend', -this.amount(amount), reason, idempotencyKey);
  }

  /** Gives back exactly what an earlier spend (same platform, same idempotency key) took. Applied once. */
  async refund(client: string, subject: string, spendKey: string, reason: string) {
    if (!spendKey) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Refunds need the idempotency key of the spend.' });
    const spend = await this.entries.findOneBy({ source: client, idempotencyKey: spendKey, subject, kind: 'spend' });
    if (!spend) throw new NotFoundException({ code: 'SPEND_NOT_FOUND', message: 'There is no matching spend to refund.' });
    return this.change(client, subject, 'refund', -spend.delta, reason, `refund:${spendKey}`);
  }

  /** One-time move of a platform's local balance into the shared wallet (idempotent per key). */
  async import(client: string, subject: string, amount: number, idempotencyKey: string) {
    if (!idempotencyKey) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Imports need an idempotency key.' });
    if (!Number.isInteger(amount) || amount < 0 || amount > MAX_AMOUNT) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: `amount must be a whole number between 0 and ${MAX_AMOUNT}.` });
    if (amount === 0) return { ...(await this.balance(client, subject)), entryId: '', replayed: false };
    return this.change(client, subject, 'import', amount, `Balance moved from ${client}`, idempotencyKey);
  }

  /** Active token packages both apps sell, cheapest first. */
  async listPackages() {
    const rows = await this.packages.find({ where: { active: true }, order: { tokenCount: 'ASC' } });
    return rows.map(({ id, name, description, tokenCount, price, currency }) => ({ id, name, description, tokenCount, price, currency }));
  }

  /** Replaces the packages managed by `client` with `items` (others are kept). */
  async syncPackages(client: string, items: Array<{ id: string; name: string; description?: string | null; tokenCount: number; price: number; currency: string; active?: boolean }>) {
    for (const item of items) {
      if (!item.id || !Number.isInteger(item.tokenCount) || item.tokenCount <= 0 || !(item.price > 0) || !/^[A-Za-z]{3}$/.test(item.currency ?? '')) {
        throw new BadRequestException({ code: 'INVALID_PACKAGE', message: `Invalid token package ${item.id ?? ''}.` });
      }
    }
    await this.dataSource.transaction(async (manager) => {
      await manager.delete(CoreTokenPackage, { source: client });
      if (items.length) {
        await manager.save(items.map((item) => manager.create(CoreTokenPackage, {
          id: String(item.id).slice(0, 64), name: item.name.slice(0, 150), description: item.description?.slice(0, 500) ?? null,
          tokenCount: item.tokenCount, price: Math.round(item.price * 100) / 100, currency: item.currency.toUpperCase(), active: item.active !== false, source: client,
        })));
      }
    });
    return this.listPackages();
  }

  async listPrices() {
    return (await this.prices.find({ order: { service: 'ASC' } })).map(({ service, tokenCost }) => ({ service, tokenCost }));
  }

  async setPrice(service: string, tokenCost: number) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,49}$/.test(service ?? '')) throw new BadRequestException({ code: 'INVALID_SERVICE', message: 'Invalid service name.' });
    if (!Number.isInteger(tokenCost) || tokenCost < 0 || tokenCost > 10_000) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: 'tokenCost must be a whole number between 0 and 10000.' });
    await this.prices.save({ service, tokenCost });
    return { service, tokenCost };
  }

  private amount(amount: number) {
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT) throw new BadRequestException({ code: 'INVALID_AMOUNT', message: `amount must be a whole number between 1 and ${MAX_AMOUNT}.` });
    return amount;
  }

  private async assertLinked(client: string, subject: string) {
    if (!(await this.identity.isLinked(subject, client))) {
      throw new ForbiddenException({ code: 'SUBJECT_NOT_LINKED', message: 'This traveler has not signed in to this app through TravelerCore yet.' });
    }
  }

  private async change(client: string, subject: string, kind: WalletEntryKind, delta: number, reason: string, idempotencyKey?: string): Promise<WalletChange> {
    await this.assertLinked(client, subject);
    const key = idempotencyKey?.trim().slice(0, 150) || null;
    const label = (reason || kind).trim().slice(0, 200);
    if (key) {
      const replay = await this.replay(client, key, subject);
      if (replay) return replay;
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        await manager.createQueryBuilder().insert().into(CoreWallet).values({ subject, balance: 0 }).orIgnore().execute();
        const result = await manager.createQueryBuilder().update(CoreWallet)
          .set({ balance: () => `balance + ${delta}` })
          .where(delta < 0 ? 'subject = :subject AND balance >= :needed' : 'subject = :subject', { subject, needed: -delta })
          .execute();
        if (!result.affected) await this.notEnough(manager, subject, -delta, label);
        const wallet = await manager.findOneByOrFail(CoreWallet, { subject });
        const entry = await manager.save(manager.create(CoreWalletEntry, { subject, kind, delta, balanceAfter: wallet.balance, reason: label, source: client, idempotencyKey: key }));
        return { subject, availableTokens: wallet.balance, entryId: entry.id, replayed: false };
      });
    } catch (error) {
      // A concurrent request with the same key won the race; its transaction is the one that counts.
      if (key && (error as { code?: string }).code === 'ER_DUP_ENTRY') {
        const replay = await this.replay(client, key, subject);
        if (replay) return replay;
      }
      throw error;
    }
  }

  private async replay(client: string, key: string, subject: string): Promise<WalletChange | null> {
    const entry = await this.entries.findOneBy({ source: client, idempotencyKey: key });
    if (!entry) return null;
    if (entry.subject !== subject) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This idempotency key was already used for another traveler.' });
    const wallet = await this.wallets.findOneBy({ subject });
    return { subject, availableTokens: wallet?.balance ?? 0, entryId: entry.id, replayed: true };
  }

  private async notEnough(manager: EntityManager, subject: string, required: number, reason: string): Promise<never> {
    const wallet = await manager.findOneBy(CoreWallet, { subject });
    throw new HttpException({ code: 'NOT_ENOUGH_TOKENS', message: `Not enough tokens for ${reason}`, requiredTokens: required, availableTokens: wallet?.balance ?? 0 }, HttpStatus.PAYMENT_REQUIRED);
  }
}
