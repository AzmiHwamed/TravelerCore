import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** Maps an upstream identity (Firebase, Google or Facebook) to one Core subject. */
@Entity('traveler_core_provider_links')
@Index(['provider', 'providerSubject'], { unique: true })
export class CoreProviderLink {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ length: 32 }) provider!: string;
  @Column({ name: 'provider_subject', length: 255 }) providerSubject!: string;
  @Column({ name: 'subject', type: 'varchar', length: 36 }) subject!: string;
}
