import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

const decimal = { to: (v: number | null) => v, from: (v: string | null) => (v == null ? null : Number(v)) };

/**
 * An expense shared through TravelerCore. Added in one app (today SmartTravel: manual entry or a
 * scanned receipt) and readable by the others (GoCity shows a trip's expenses). The app that added
 * it owns it: only that app changes or deletes it, keyed by (platform, local id).
 */
@Entity('traveler_core_expenses')
@Index('UQ_core_expenses_local', ['platform', 'localId'], { unique: true })
@Index('IDX_core_expenses_trip', ['tripId', 'deletedAt'])
@Index('IDX_core_expenses_owner', ['ownerSubject', 'deletedAt'])
export class CoreExpense {
  @PrimaryColumn({ type: 'varchar', length: 36 }) id!: string;
  @Column({ name: 'owner_subject', type: 'varchar', length: 36 }) ownerSubject!: string;
  /** Shared trip (traveler_core_trips.id) the expense belongs to, if any. */
  @Column({ name: 'trip_id', type: 'varchar', length: 36, nullable: true }) tripId!: string | null;
  /** App that added it, and that app's own expense id. */
  @Column({ type: 'varchar', length: 50 }) platform!: string;
  @Column({ name: 'local_id', type: 'varchar', length: 64 }) localId!: string;
  @Column({ type: 'decimal', precision: 12, scale: 2, transformer: decimal }) amount!: number;
  @Column({ type: 'varchar', length: 3, nullable: true }) currency!: string | null;
  /** The amount in the trip's currency, when the app could convert it. */
  @Column({ name: 'trip_amount', type: 'decimal', precision: 12, scale: 2, nullable: true, transformer: decimal }) tripAmount!: number | null;
  @Column({ name: 'trip_currency', type: 'varchar', length: 3, nullable: true }) tripCurrency!: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) category!: string | null;
  @Column({ name: 'category_color', type: 'varchar', length: 20, nullable: true }) categoryColor!: string | null;
  @Column({ type: 'varchar', length: 255, nullable: true }) shop!: string | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) description!: string | null;
  /** When the expense happened. */
  @Column({ name: 'spent_at', type: 'datetime' }) spentAt!: Date;
  @Column({ name: 'place_id', type: 'varchar', length: 255, nullable: true }) placeId!: string | null;
  @Column({ type: 'varchar', length: 500, nullable: true }) address!: string | null;
  @Column({ type: 'decimal', precision: 10, scale: 7, nullable: true, transformer: decimal }) latitude!: number | null;
  @Column({ type: 'decimal', precision: 10, scale: 7, nullable: true, transformer: decimal }) longitude!: number | null;
  @Column({ name: 'maps_uri', type: 'varchar', length: 1024, nullable: true }) mapsUri!: string | null;
  /** True when it was added from a scanned receipt. */
  @Column({ type: 'boolean', default: false }) scanned!: boolean;
  @Column({ type: 'int', default: 1 }) version!: number;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
  @Column({ name: 'deleted_at', type: 'datetime', nullable: true }) deletedAt!: Date | null;
}
