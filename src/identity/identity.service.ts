import { ConflictException, Injectable, Logger, NotFoundException, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomUUID } from 'crypto';
import { existsSync, readFileSync, renameSync } from 'fs';
import { join } from 'path';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, LessThan, Repository } from 'typeorm';
import { CoreAccount } from './entities/core-account.entity';
import { CoreAccountLink } from './entities/core-account-link.entity';
import { CoreProviderLink } from './entities/core-provider-link.entity';
import { CoreRefreshToken } from './entities/core-refresh-token.entity';
import { CoreMobileHandoff } from './entities/core-mobile-handoff.entity';
import { IssueProviderIdentityDto, LoginIdentityDto, RegisterIdentityDto } from './identity.dto';

type TokenType = 'access' | 'refresh';
/** Profile fields both products share. */
export const SHARED_PROFILE_FIELDS = ['firstName', 'lastName', 'photoUrl', 'phone', 'language', 'currency'] as const;
export type SharedProfilePatch = Partial<Record<(typeof SHARED_PROFILE_FIELDS)[number], string | null>>;
type TokenClaims = { sub: string; email: string; sv: number; typ: TokenType; exp?: number; jti?: string; fam?: string };
/** A just-rotated refresh token presented again within this window is treated as a parallel request, not theft. */
const ROTATION_GRACE_MS = 30_000;

/**
 * Shared identity authority. MySQL (traveler_core_accounts) is the single source of truth:
 * every lookup goes to the database so sessions survive restarts and work across replicas.
 */
@Injectable()
export class IdentityService implements OnModuleInit {
  private readonly logger = new Logger(IdentityService.name);
  readonly refreshTtlDays: number;
  private readonly accessTtl: string;
  private readonly publicUrl: string;

  constructor(private readonly jwt: JwtService, @InjectRepository(CoreAccount) private readonly repository: Repository<CoreAccount>, @InjectRepository(CoreAccountLink) private readonly links: Repository<CoreAccountLink>, @InjectRepository(CoreProviderLink) private readonly providerLinks: Repository<CoreProviderLink>, @InjectRepository(CoreRefreshToken) private readonly refreshTokens: Repository<CoreRefreshToken>, @InjectRepository(CoreMobileHandoff) private readonly mobileHandoffs: Repository<CoreMobileHandoff>, config: ConfigService) {
    this.refreshTtlDays = Number(config.get('TRAVELER_CORE_REFRESH_TTL_DAYS') ?? 30);
    this.accessTtl = config.get<string>('TRAVELER_CORE_ACCESS_TTL') ?? '15m';
    this.publicUrl = (config.get<string>('TRAVELER_CORE_PUBLIC_URL') || `http://localhost:${config.get<string>('PORT') ?? 3002}`).replace(/\/+$/, '');
  }

  /** One-time import of accounts created by the old JSON-file store, so nobody loses their identity. */
  async onModuleInit() {
    const pruneTimer = setInterval(() => void this.pruneRefreshTokens().catch((error) => this.logger.warn(`Refresh-token pruning failed: ${(error as Error).message}`)), 3_600_000);
    pruneTimer.unref();
    const legacyPath = join(process.cwd(), 'data', 'identities.json');
    if (!existsSync(legacyPath)) return;
    try {
      const legacy = JSON.parse(readFileSync(legacyPath, 'utf8')) as CoreAccount[];
      for (const account of legacy) {
        const email = this.normalize(account.email);
        if (await this.repository.existsBy([{ id: account.id }, { email }])) continue;
        await this.repository.save(this.repository.create({ ...account, email }));
        this.logger.log(`Imported legacy identity ${account.id}`);
      }
      renameSync(legacyPath, `${legacyPath}.imported`);
    } catch (error) {
      this.logger.warn(`Could not import ${legacyPath}: ${(error as Error).message}`);
    }
  }

  async register(dto: RegisterIdentityDto) {
    const email = this.normalize(dto.email);
    if (await this.repository.existsBy({ email })) throw new ConflictException({ code: 'ACCOUNT_EXISTS', message: 'A TravelerCore account already exists for this email. Sign in instead.' });
    const account = this.repository.create({ id: randomUUID(), email, passwordHash: await bcrypt.hash(dto.password, 12), firstName: dto.firstName, lastName: dto.lastName, enabled: true, sessionVersion: 0, emailVerified: dto.emailVerified === true });
    await this.repository.save(account);
    return this.tokens(account);
  }

  async login(dto: LoginIdentityDto) {
    const account = await this.repository.findOneBy({ email: this.normalize(dto.email) });
    if (!account || !account.enabled || !(await bcrypt.compare(dto.password, account.passwordHash))) throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' });
    // Password + a product-verified email together prove ownership: upgrade older/unverified identities.
    if (dto.emailVerified === true && !account.emailVerified) {
      account.emailVerified = true;
      await this.repository.update(account.id, { emailVerified: true });
    }
    return this.tokens(account);
  }

  /**
   * The calling product verified that its user owns `email` and asks for that person's Core session.
   * An identity whose email was never verified may have been created by someone else with this
   * email, so a product that is not linked to it yet gets no tokens for it (no takeover by email).
   */
  async issueForEmail(email: string, client: string) {
    const account = await this.repository.findOneBy({ email: this.normalize(email) });
    if (!account || !account.enabled) throw new UnauthorizedException({ code: 'IDENTITY_NOT_AVAILABLE', message: 'This shared TravelerCore account is unavailable. Please sign in again.' });
    await this.assertMayLinkByEmail(account, client);
    return this.tokens(account);
  }

  /** Called only by a product backend after it has verified the upstream provider token. */
  async issueForProvider(dto: IssueProviderIdentityDto, client: string) {
    const existing = await this.providerLinks.findOneBy({ provider: dto.provider, providerSubject: dto.providerSubject });
    if (existing) {
      const account = await this.repository.findOneBy({ id: existing.subject });
      if (!account || !account.enabled) throw new UnauthorizedException({ code: 'IDENTITY_NOT_AVAILABLE', message: 'This shared TravelerCore account is unavailable.' });
      return this.tokens(account);
    }
    const email = this.normalize(dto.email);
    let account = await this.repository.findOneBy({ email });
    if (!account) {
      account = this.repository.create({ id: randomUUID(), email, passwordHash: await bcrypt.hash(randomUUID(), 12), firstName: dto.firstName, lastName: dto.lastName, enabled: true, sessionVersion: 0, emailVerified: dto.emailVerified === true });
      await this.repository.save(account);
    } else {
      // Joining an existing identity by email needs a verified email on both sides.
      if (dto.emailVerified !== true) throw new ConflictException({ code: 'EMAIL_NOT_VERIFIED', message: 'Verify your email address before connecting it to your Traveler account.' });
      await this.assertMayLinkByEmail(account, client);
    }
    await this.providerLinks.save(this.providerLinks.create({ provider: dto.provider, providerSubject: dto.providerSubject, subject: account.id }));
    return this.tokens(account);
  }

  /**
   * Rotates a refresh token: the presented token is revoked and a new one is issued in the same family.
   * A token that was already rotated or revoked is refused; if it was rotated more than
   * ROTATION_GRACE_MS ago it must have been copied, so the whole family is revoked (theft detection).
   * Tokens issued before rotation existed (no `jti`) are accepted once and moved into a new family.
   */
  async refresh(refreshToken: string) {
    const expired = () => new UnauthorizedException({ code: 'SESSION_EXPIRED', message: 'Your shared session expired. Please sign in with your email and password.' });
    const verified = await this.verifyWithClaims(refreshToken, 'refresh');
    if (!verified) throw expired();
    const { account, claims } = verified;
    const id = claims.jti ?? this.legacyTokenId(refreshToken);
    const row = await this.refreshTokens.findOneBy({ id });
    if (row?.revokedAt) {
      // Only a token that was rotated (used) earlier and shows up again means theft; a token revoked by
      // logout or an earlier theft detection is simply refused.
      const stolen = row.revokedReason === 'rotated' && Date.now() - row.revokedAt.getTime() >= ROTATION_GRACE_MS;
      if (stolen) {
        await this.revokeFamily(row.familyId, 'reuse');
        this.logger.warn(`Revoked refresh-token family ${row.familyId} of ${account.id}: an already used token was presented again`);
      }
      throw expired();
    }
    let familyId: string;
    if (claims.jti) {
      if (!row || row.expiresAt.getTime() <= Date.now()) throw expired();
      // Only one request can consume the token; a parallel one sees affected = 0.
      const consumed = await this.refreshTokens.update({ id, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: 'rotated' });
      if (!consumed.affected) throw expired();
      familyId = row.familyId;
    } else {
      // Legacy token: record it as used, so presenting it again counts as reuse.
      familyId = randomUUID();
      try {
        await this.refreshTokens.insert({ id, subject: account.id, familyId, expiresAt: new Date((claims.exp ?? 0) * 1000), revokedAt: new Date(), revokedReason: 'rotated', replacedBy: null });
      } catch {
        throw expired(); // used by a parallel request at the same moment
      }
    }
    const tokens = await this.issueTokens(account, familyId);
    await this.refreshTokens.update({ id }, { replacedBy: tokens.refreshTokenId });
    return this.withoutTokenId(tokens);
  }

  async sessionProfile(refreshToken: string) {
    const verified = await this.verifyWithClaims(refreshToken, 'refresh');
    if (!verified || !(await this.refreshTokenActive(refreshToken, verified.claims))) return null;
    return this.profile(verified.account);
  }

  /** Signs this browser/device out: revokes the presented refresh token's whole family. */
  async revokeSession(refreshToken: string) {
    const claims = await this.jwt.verifyAsync<TokenClaims>(refreshToken).catch(() => null);
    if (!claims || claims.typ !== 'refresh') return false;
    const row = await this.refreshTokens.findOneBy({ id: claims.jti ?? this.legacyTokenId(refreshToken) });
    if (row) await this.revokeFamily(row.familyId, 'logout');
    else if (!claims.jti) {
      // Legacy token never refreshed: store it as revoked so it can't be used any more.
      await this.refreshTokens.insert({ id: this.legacyTokenId(refreshToken), subject: claims.sub, familyId: randomUUID(), expiresAt: new Date((claims.exp ?? 0) * 1000), revokedAt: new Date(), revokedReason: 'logout', replacedBy: null }).catch(() => undefined);
    }
    return true;
  }

  /**
   * Signs a traveler out everywhere (password reset, account problems): every access and refresh
   * token stops working, including tokens issued before rotation existed.
   */
  async revokeAllForSubject(subject: string, reason = 'revoked') {
    await this.repository.increment({ id: subject }, 'sessionVersion', 1);
    await this.refreshTokens.update({ subject, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: reason });
  }

  async validate(accessToken: string) {
    const account = await this.verify(accessToken, 'access');
    if (!account) throw new UnauthorizedException({ code: 'ACCESS_TOKEN_INVALID', message: 'Your shared sign-in has expired. Please sign in again.' });
    return this.profile(account);
  }

  /** Creates a code that the destination product can exchange once for its own Core token pair. */
  async createMobileHandoff(sourceClient: string, targetClient: string, subject: string) {
    if (sourceClient === targetClient) throw new ConflictException({ code: 'HANDOFF_TARGET_INVALID', message: 'The destination app must be different from the current app.' });
    const account = await this.repository.findOneBy({ id: subject, enabled: true });
    if (!account) throw new UnauthorizedException({ code: 'SOURCE_NOT_LINKED', message: 'The current product is not linked to this traveler.' });
    if (!(await this.isLinked(account.id, sourceClient))) throw new UnauthorizedException({ code: 'SOURCE_NOT_LINKED', message: 'The current product is not linked to this traveler.' });
    const code = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 60_000);
    await this.mobileHandoffs.insert({ codeHash: this.handoffCodeHash(code), subject: account.id, sourceClient, targetClient, expiresAt, usedAt: null });
    return { code, expiresIn: 60 };
  }

  /** Atomically consumes a handoff code. Only the product named by the source can redeem it. */
  async exchangeMobileHandoff(targetClient: string, code: string) {
    const codeHash = this.handoffCodeHash(code);
    const handoff = await this.mobileHandoffs.findOneBy({ codeHash });
    if (!handoff || handoff.targetClient !== targetClient || handoff.usedAt || handoff.expiresAt.getTime() <= Date.now()) throw new UnauthorizedException({ code: 'HANDOFF_INVALID', message: 'This app handoff is invalid, expired, or has already been used.' });
    const used = await this.mobileHandoffs.update({ id: handoff.id, usedAt: IsNull() }, { usedAt: new Date() });
    if (!used.affected) throw new UnauthorizedException({ code: 'HANDOFF_INVALID', message: 'This app handoff has already been used.' });
    const account = await this.repository.findOneBy({ id: handoff.subject });
    if (!account || !account.enabled) throw new UnauthorizedException({ code: 'IDENTITY_NOT_AVAILABLE', message: 'This shared TravelerCore account is unavailable.' });
    await this.recordLink(account.id, targetClient);
    return this.tokens(account);
  }

  /** Signs the user out of every product by invalidating all existing access and refresh tokens. */
  async revokeAllSessions(refreshToken: string) {
    const verified = await this.verifyWithClaims(refreshToken, 'refresh');
    if (!verified || !(await this.refreshTokenActive(refreshToken, verified.claims))) return false;
    await this.revokeAllForSubject(verified.account.id, 'logout-all');
    return true;
  }

  /** Returns the account only when the token is genuine, of the expected type, and its session has not been revoked. */
  private async verify(token: string, type: TokenType): Promise<CoreAccount | null> {
    return (await this.verifyWithClaims(token, type))?.account ?? null;
  }

  private async verifyWithClaims(token: string, type: TokenType): Promise<{ account: CoreAccount; claims: TokenClaims } | null> {
    try {
      const claims = await this.jwt.verifyAsync<TokenClaims>(token);
      if (claims.typ !== type) return null;
      const account = await this.repository.findOneBy({ id: claims.sub });
      if (!account || !account.enabled || claims.sv !== account.sessionVersion) return null;
      return { account, claims };
    } catch {
      return null;
    }
  }

  /** A refresh token is active when its row exists and is not revoked (legacy tokens: not recorded as used). */
  private async refreshTokenActive(token: string, claims: TokenClaims) {
    const row = await this.refreshTokens.findOneBy({ id: claims.jti ?? this.legacyTokenId(token) });
    if (!claims.jti) return !row;
    return !!row && !row.revokedAt && row.expiresAt.getTime() > Date.now();
  }

  private legacyTokenId(token: string) {
    return `legacy:${createHash('sha256').update(token).digest('hex').slice(0, 64)}`;
  }

  private handoffCodeHash(code: string) { return createHash('sha256').update(code).digest('hex'); }

  private async revokeFamily(familyId: string, reason: string) {
    await this.refreshTokens.update({ familyId, revokedAt: IsNull() }, { revokedAt: new Date(), revokedReason: reason });
  }

  private async tokens(account: CoreAccount, familyId?: string) {
    return this.withoutTokenId(await this.issueTokens(account, familyId));
  }

  /** Issues an access token and a stored refresh token (a new family unless `familyId` continues one). */
  private async issueTokens(account: CoreAccount, familyId: string = randomUUID()) {
    const claims = { sub: account.id, email: account.email, sv: account.sessionVersion };
    const refreshTokenId = randomUUID();
    const accessToken = await this.jwt.signAsync({ ...claims, typ: 'access' }, { expiresIn: this.accessTtl });
    const refreshToken = await this.jwt.signAsync({ ...claims, typ: 'refresh', jti: refreshTokenId, fam: familyId }, { expiresIn: `${this.refreshTtlDays}d` });
    const refreshExp = this.jwt.decode<TokenClaims>(refreshToken)?.exp ?? Math.floor(Date.now() / 1000) + this.refreshTtlDays * 86_400;
    await this.refreshTokens.insert({ id: refreshTokenId, subject: account.id, familyId, expiresAt: new Date(refreshExp * 1000), revokedAt: null, revokedReason: null, replacedBy: null });
    const exp = this.jwt.decode<TokenClaims>(accessToken)?.exp;
    const expiresIn = exp ? Math.max(0, exp - Math.floor(Date.now() / 1000)) : 900;
    return { subject: account.id, email: account.email, accessToken, refreshToken, expiresIn, refreshTokenId };
  }

  private withoutTokenId<T extends { refreshTokenId: string }>({ refreshTokenId: _id, ...tokens }: T) {
    return tokens;
  }

  /** Deletes refresh-token rows that expired more than a day ago (hourly). */
  private async pruneRefreshTokens() {
    const result = await this.refreshTokens.delete({ expiresAt: LessThan(new Date(Date.now() - 86_400_000)) });
    if (result.affected) this.logger.log(`Pruned ${result.affected} expired refresh token(s)`);
  }

  /**
   * An identity may be handed out by email alone only when its email is verified, or when the calling
   * product is already linked to it (it linked before this rule existed, so nothing new is exposed).
   */
  private async assertMayLinkByEmail(account: CoreAccount, client: string) {
    if (account.emailVerified || (await this.links.existsBy({ subject: account.id, client }))) return;
    this.logger.warn(`Refused to link ${client} to unverified identity ${account.id} by email`);
    throw new ConflictException({ code: 'IDENTITY_EMAIL_UNVERIFIED', message: 'A Traveler account with this email exists but its email is not verified. Sign in to it with its password to connect it.' });
  }

  /** Remembers that `client` signed this traveler in (or validated their token) through Core. */
  async recordLink(subject: string, client: string) {
    await this.links.createQueryBuilder().insert().into(CoreAccountLink).values({ subject, client }).orIgnore().execute();
  }

  /** True when the traveler exists, is enabled and has been linked to `client`. */
  async isLinked(subject: string, client: string) {
    if (!(await this.repository.existsBy({ id: subject, enabled: true }))) return false;
    return this.links.existsBy({ subject, client });
  }

  /** Shared profile of a traveler, for product backends. */
  async getProfile(subject: string) {
    const account = await this.repository.findOneBy({ id: subject });
    if (!account || !account.enabled) throw new NotFoundException({ code: 'IDENTITY_NOT_FOUND', message: 'This traveler does not exist.' });
    return this.profile(account);
  }

  /** Original image URL retained by Core; public clients use the canonical Core URL instead. */
  async getProfilePhotoSource(subject: string) {
    const account = await this.repository.findOneBy({ id: subject });
    if (!account || !account.enabled) throw new NotFoundException({ code: 'IDENTITY_NOT_FOUND', message: 'This traveler does not exist.' });
    return account.photoUrl ?? null;
  }

  /**
   * Updates the shared profile. Only the given fields change (null clears a field). The version
   * increases on every real change so the other product knows to apply it.
   */
  async updateProfile(subject: string, patch: SharedProfilePatch) {
    const account = await this.repository.findOneBy({ id: subject });
    if (!account || !account.enabled) throw new NotFoundException({ code: 'IDENTITY_NOT_FOUND', message: 'This traveler does not exist.' });
    let changed = false;
    for (const key of SHARED_PROFILE_FIELDS) {
      if (patch[key] === undefined) continue;
      const incoming = typeof patch[key] === 'string' ? (patch[key] as string).trim() || null : null;
      // Products receive Core's canonical URL on reads. Do not overwrite the original upload
      // with that redirect URL when they later save another profile field.
      const value = key === 'photoUrl' && incoming === this.profilePhotoUrl(account.id) ? account.photoUrl ?? null : incoming;
      if ((account[key] ?? null) !== value) { (account as unknown as Record<string, string | null>)[key] = value; changed = true; }
    }
    if (changed) {
      account.profileVersion = (account.profileVersion ?? 0) + 1;
      await this.repository.save(account);
    }
    return this.profile(account);
  }

  private profile(account: CoreAccount) {
    return {
      id: account.id,
      email: account.email,
      emailVerified: account.emailVerified === true,
      firstName: account.firstName ?? null,
      lastName: account.lastName ?? null,
      photoUrl: account.photoUrl ? this.profilePhotoUrl(account.id) : null,
      phone: account.phone ?? null,
      language: account.language ?? null,
      currency: account.currency ?? null,
      profileVersion: account.profileVersion ?? 0,
    };
  }

  private profilePhotoUrl(subject: string) {
    return `${this.publicUrl}/api/profile-images/${encodeURIComponent(subject)}`;
  }

  private normalize(email: string) {
    return email.trim().toLowerCase();
  }
}
