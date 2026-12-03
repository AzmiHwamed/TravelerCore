import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('traveler_core_accounts')
export class CoreAccount {
  @PrimaryColumn({ type: 'varchar', length: 36 }) id!: string;
  @Column({ unique: true, length: 255 }) email!: string;
  @Column({ name: 'password_hash', type: 'varchar', length: 255 }) passwordHash!: string;
  @Column({ name: 'first_name', nullable: true, length: 100 }) firstName?: string;
  @Column({ name: 'last_name', nullable: true, length: 100 }) lastName?: string;
  @Column({ default: true }) enabled!: boolean;
  @Column({ name: 'session_version', type: 'int', default: 0 }) sessionVersion!: number;
  /**
   * True only when a product proved the person owns this email (verified sign-up email, verified
   * Google/Firebase email). Products may link an existing local account to this identity by
   * email only when this is true. Identities created before this flag existed start as false.
   */
  @Column({ name: 'email_verified', type: 'boolean', default: false }) emailVerified!: boolean;

  // ── Shared profile (edited in GoCity or SmartTravel, mirrored to the other) ──
  @Column({ name: 'photo_url', type: 'varchar', length: 1024, nullable: true }) photoUrl?: string | null;
  @Column({ type: 'varchar', length: 30, nullable: true }) phone?: string | null;
  /** Language code, e.g. en, ar, zh-CN. */
  @Column({ type: 'varchar', length: 10, nullable: true }) language?: string | null;
  /** ISO 4217 currency code, e.g. USD. */
  @Column({ type: 'varchar', length: 3, nullable: true }) currency?: string | null;
  /** Incremented on every profile change, so apps only apply changes they have not seen yet. */
  @Column({ name: 'profile_version', type: 'int', default: 0 }) profileVersion!: number;
}
