import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * One issued refresh token, so it can be revoked. Refresh tokens rotate: each refresh revokes the
 * presented token and issues a new one in the same family. Presenting a revoked token again means it
 * was copied, so the whole family (that sign-in on every app) is revoked.
 */
@Entity('traveler_core_refresh_tokens')
@Index(['subject'])
@Index(['familyId'])
export class CoreRefreshToken {
  /** The token's `jti`; for tokens issued before rotation existed: `legacy:` + SHA-256 of the token. */
  @PrimaryColumn({ type: 'varchar', length: 80 }) id!: string;
  @Column({ type: 'varchar', length: 36 }) subject!: string;
  /** All tokens descending from one sign-in. */
  @Column({ name: 'family_id', type: 'varchar', length: 36 }) familyId!: string;
  @Column({ name: 'expires_at', type: 'datetime' }) expiresAt!: Date;
  @Column({ name: 'revoked_at', type: 'datetime', nullable: true }) revokedAt!: Date | null;
  /** rotated | reuse | logout | logout-all | revoked */
  @Column({ name: 'revoked_reason', type: 'varchar', length: 20, nullable: true }) revokedReason!: string | null;
  @Column({ name: 'replaced_by', type: 'varchar', length: 80, nullable: true }) replacedBy!: string | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
