import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/**
 * A trip shared between GoCity and SmartTravel. Only the fields both apps understand live here;
 * app-specific details (itinerary, hotel, AI plan, budgets per category…) stay in each app.
 */
@Entity('traveler_core_trips')
@Index('IDX_core_trips_owner', ['ownerSubject', 'deletedAt'])
export class CoreTrip {
  @PrimaryColumn({ type: 'varchar', length: 36 }) id!: string;
  @Column({ name: 'owner_subject', type: 'varchar', length: 36 }) ownerSubject!: string;
  @Column({ type: 'varchar', length: 150 }) title!: string;
  /** City or destination name. */
  @Column({ type: 'varchar', length: 200, nullable: true }) destination!: string | null;
  @Column({ type: 'varchar', length: 100, nullable: true }) country!: string | null;
  @Column({ name: 'start_date', type: 'date', nullable: true }) startDate!: string | null;
  @Column({ name: 'end_date', type: 'date', nullable: true }) endDate!: string | null;
  @Column({ type: 'int', default: 1 }) travelers!: number;
  @Column({ name: 'cover_url', type: 'varchar', length: 1024, nullable: true }) coverUrl!: string | null;
  @Column({ type: 'text', nullable: true }) notes!: string | null;
  /** Total trip budget in `currency` (major units), when the app knows it. */
  @Column({ name: 'budget_total', type: 'decimal', precision: 12, scale: 2, nullable: true, transformer: { to: (v: number | null) => v, from: (v: string | null) => (v == null ? null : Number(v)) } }) budgetTotal!: number | null;
  @Column({ type: 'varchar', length: 3, nullable: true }) currency!: string | null;
  /** Incremented on every change; apps apply versions they have not seen (last write wins). */
  @Column({ type: 'int', default: 1 }) version!: number;
  /** Client name of the app that made the latest change. */
  @Column({ name: 'updated_by', type: 'varchar', length: 50 }) updatedBy!: string;
  @CreateDateColumn({ name: 'created_at' }) createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt!: Date;
  /** Soft delete: the owner deleted it in one app. Linked copies in other apps are kept, unlinked. */
  @Column({ name: 'deleted_at', type: 'datetime', nullable: true }) deletedAt!: Date | null;
}

/** Travelers who can see a shared trip (the owner is always a member). */
@Entity('traveler_core_trip_members')
export class CoreTripMember {
  @PrimaryColumn({ name: 'trip_id', type: 'varchar', length: 36 }) tripId!: string;
  @PrimaryColumn({ type: 'varchar', length: 36 }) subject!: string;
}

/** Which local trip in which app mirrors a Core trip. One local trip per app per Core trip. */
@Entity('traveler_core_trip_links')
@Index('UQ_core_trip_links_local', ['platform', 'localId'], { unique: true })
@Index('UQ_core_trip_links_trip', ['tripId', 'platform'], { unique: true })
export class CoreTripLink {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ name: 'trip_id', type: 'varchar', length: 36 }) tripId!: string;
  @Column({ type: 'varchar', length: 50 }) platform!: string;
  @Column({ name: 'local_id', type: 'varchar', length: 64 }) localId!: string;
  @CreateDateColumn({ name: 'linked_at' }) linkedAt!: Date;
}
