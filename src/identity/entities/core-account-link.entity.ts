import { CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * Records that a platform (client name, e.g. "gocity") has a traveler linked: it signed the
 * traveler in or validated their token through Core. Wallet and profile calls are only accepted
 * for subjects linked to the calling platform.
 */
@Entity('traveler_core_account_links')
export class CoreAccountLink {
  @PrimaryColumn({ type: 'varchar', length: 36 }) subject!: string;
  @PrimaryColumn({ type: 'varchar', length: 50 }) client!: string;
  @CreateDateColumn({ name: 'linked_at' }) linkedAt!: Date;
}
