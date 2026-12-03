import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** A short-lived, single-use handoff from one native product to the other. */
@Entity('traveler_core_mobile_handoffs')
@Index(['codeHash'], { unique: true })
@Index(['expiresAt'])
export class CoreMobileHandoff {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'code_hash', type: 'varchar', length: 64 }) codeHash!: string;
  @Column({ type: 'varchar', length: 36 }) subject!: string;
  @Column({ name: 'source_client', type: 'varchar', length: 64 }) sourceClient!: string;
  @Column({ name: 'target_client', type: 'varchar', length: 64 }) targetClient!: string;
  @Column({ name: 'expires_at', type: 'datetime' }) expiresAt!: Date;
  @Column({ name: 'used_at', type: 'datetime', nullable: true }) usedAt!: Date | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
}
