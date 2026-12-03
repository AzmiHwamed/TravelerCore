import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** One shared token balance per traveler, used by GoCity and SmartTravel. */
@Entity('traveler_core_wallets')
export class CoreWallet {
  @PrimaryColumn({ type: 'varchar', length: 36 }) subject!: string;
  @Column({ type: 'int', default: 0 }) balance!: number;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
}

export type WalletEntryKind = 'grant' | 'spend' | 'refund' | 'import';

/** Append-only ledger. (source, idempotency_key) is unique so a retried request is applied once. */
@Entity('traveler_core_wallet_entries')
@Index('IDX_wallet_entries_subject', ['subject', 'createdAt'])
@Index('UQ_wallet_entries_idempotency', ['source', 'idempotencyKey'], { unique: true })
export class CoreWalletEntry {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar', length: 36 }) subject!: string;
  @Column({ type: 'varchar', length: 10 }) kind!: WalletEntryKind;
  /** Positive for credits, negative for debits. */
  @Column({ type: 'int' }) delta!: number;
  @Column({ name: 'balance_after', type: 'int' }) balanceAfter!: number;
  @Column({ type: 'varchar', length: 200 }) reason!: string;
  /** Client name of the platform that made the change (from its credential, never from the body). */
  @Column({ type: 'varchar', length: 50 }) source!: string;
  @Column({ name: 'idempotency_key', type: 'varchar', length: 150, nullable: true }) idempotencyKey!: string | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}

/**
 * Token packages travelers can buy in either app (managed in SmartTravel's admin and synced here,
 * so GoCity sells exactly the same packages). The price is in `currency` (major units).
 */
@Entity('traveler_core_token_packages')
export class CoreTokenPackage {
  @PrimaryColumn({ type: 'varchar', length: 64 }) id!: string;
  @Column({ type: 'varchar', length: 150 }) name!: string;
  @Column({ type: 'varchar', length: 500, nullable: true }) description!: string | null;
  @Column({ name: 'token_count', type: 'int' }) tokenCount!: number;
  @Column({ type: 'decimal', precision: 10, scale: 2, transformer: { to: (v: number) => v, from: (v: string) => Number(v) } }) price!: number;
  @Column({ type: 'varchar', length: 3 }) currency!: string;
  @Column({ default: true }) active!: boolean;
  /** Client name of the app that manages this package. */
  @Column({ type: 'varchar', length: 50 }) source!: string;
}

/** Centrally managed token cost of each metered AI service. */
@Entity('traveler_core_ai_prices')
export class CoreAiPrice {
  @PrimaryColumn({ type: 'varchar', length: 50 }) service!: string;
  @Column({ name: 'token_cost', type: 'int' }) tokenCost!: number;
}
