import { ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { DataSource, In, Repository } from 'typeorm';
import { IdentityService } from '../identity/identity.service';
import { CoreTrip, CoreTripLink, CoreTripMember } from './trip.entities';

/** Fields both apps share. */
export type SharedTripFields = {
  title: string;
  destination?: string | null;
  country?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  travelers?: number | null;
  coverUrl?: string | null;
  notes?: string | null;
  budgetTotal?: number | null;
  currency?: string | null;
};

type LegacyTrip = { id: string; ownerSubject: string; name: string; destination?: string; startsAt?: string; endsAt?: string; members?: string[] };

/**
 * Shared trips (MySQL). Each app keeps its own trip and mirrors the shared fields here, linked by
 * (app, local trip id). An app may only read or change trips of travelers linked to it, and only
 * trips those travelers own or are members of. Changes bump `version` (last write wins).
 */
@Injectable()
export class TripsService implements OnModuleInit {
  private readonly logger = new Logger(TripsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly identity: IdentityService,
    @InjectRepository(CoreTrip) private readonly trips: Repository<CoreTrip>,
    @InjectRepository(CoreTripMember) private readonly members: Repository<CoreTripMember>,
    @InjectRepository(CoreTripLink) private readonly links: Repository<CoreTripLink>,
  ) {}

  /** One-time, idempotent import of the old JSON store (data/trips.json is left in place as a backup). */
  async onModuleInit() {
    const file = join(process.cwd(), 'data', 'trips.json');
    if (!existsSync(file)) return;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { trips?: LegacyTrip[] };
      let imported = 0;
      for (const trip of data.trips ?? []) {
        if (!trip?.id || !trip.ownerSubject || (await this.trips.existsBy({ id: trip.id }))) continue;
        await this.trips.save(this.trips.create({
          id: trip.id, ownerSubject: trip.ownerSubject, title: (trip.name || 'Trip').slice(0, 150), destination: trip.destination ?? null,
          country: null, startDate: trip.startsAt?.slice(0, 10) ?? null, endDate: trip.endsAt?.slice(0, 10) ?? null, travelers: 1,
          coverUrl: null, notes: null, budgetTotal: null, currency: null, version: 1, updatedBy: 'legacy', deletedAt: null,
        }));
        for (const subject of new Set([trip.ownerSubject, ...(trip.members ?? [])])) {
          await this.members.createQueryBuilder().insert().into(CoreTripMember).values({ tripId: trip.id, subject }).orIgnore().execute();
        }
        imported++;
      }
      if (imported) this.logger.log(`Imported ${imported} trips from ${file} (file kept as a backup)`);
    } catch (error) {
      this.logger.warn(`Could not import ${file}: ${(error as Error).message}`);
    }
  }

  /** Creates or updates the shared copy of the caller's local trip `localId`. */
  async upsert(client: string, subject: string, localId: string, fields: SharedTripFields) {
    await this.assertLinked(client, subject);
    return this.dataSource.transaction(async (manager) => {
      const link = await manager.findOne(CoreTripLink, { where: { platform: client, localId } });
      let trip = link ? await manager.findOne(CoreTrip, { where: { id: link.tripId }, lock: { mode: 'pessimistic_write' } }) : null;
      if (link && (!trip || trip.deletedAt)) {
        // The shared trip was deleted elsewhere: start a new one for this local trip.
        await manager.delete(CoreTripLink, { id: link.id });
        trip = null;
      }
      if (trip) {
        await this.assertMember(trip, subject);
        Object.assign(trip, this.clean(fields));
        trip.version += 1;
        trip.updatedBy = client;
        await manager.save(trip);
      } else {
        const empty = { destination: null, country: null, startDate: null, endDate: null, travelers: 1, coverUrl: null, notes: null, budgetTotal: null, currency: null };
        trip = manager.create(CoreTrip, { id: randomUUID(), ownerSubject: subject, ...empty, ...this.clean(fields), version: 1, updatedBy: client, deletedAt: null });
        await manager.save(trip);
        await manager.insert(CoreTripMember, { tripId: trip.id, subject });
        await manager.insert(CoreTripLink, { tripId: trip.id, platform: client, localId });
      }
      return this.view(trip, client, await manager.find(CoreTripLink, { where: { tripId: trip.id } }));
    });
  }

  /** Links an existing shared trip to a local trip the caller just created from it ("import"). */
  async link(client: string, subject: string, tripId: string, localId: string) {
    await this.assertLinked(client, subject);
    const trip = await this.trips.findOneBy({ id: tripId });
    if (!trip || trip.deletedAt) throw new NotFoundException({ code: 'TRIP_NOT_FOUND', message: 'This trip no longer exists.' });
    await this.assertMember(trip, subject);
    const existing = await this.links.findOneBy({ tripId, platform: client });
    if (existing && existing.localId !== localId) throw new ConflictException({ code: 'TRIP_ALREADY_LINKED', message: 'This trip is already in this app.', localId: existing.localId });
    if (!existing) {
      try {
        await this.links.insert({ tripId, platform: client, localId });
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new ConflictException({ code: 'LOCAL_TRIP_ALREADY_LINKED', message: 'This local trip is already linked to another shared trip.' });
        throw error;
      }
    }
    return this.view(trip, client, await this.links.findBy({ tripId }));
  }

  /**
   * The caller deleted its local trip. The owner deleting removes the shared trip (soft delete;
   * other apps keep their copy, unlinked). A member only unlinks their copy.
   */
  async remove(client: string, subject: string, localId: string) {
    await this.assertLinked(client, subject);
    const link = await this.links.findOneBy({ platform: client, localId });
    if (!link) return { deleted: false };
    const trip = await this.trips.findOneBy({ id: link.tripId });
    await this.links.delete({ id: link.id });
    if (trip && !trip.deletedAt && trip.ownerSubject === subject) {
      trip.deletedAt = new Date();
      trip.version += 1;
      trip.updatedBy = client;
      await this.trips.save(trip);
      return { deleted: true };
    }
    return { deleted: false };
  }

  /** The traveler's shared trips, plus deleted ones still linked in the calling app (so it can unlink them). */
  async list(client: string, subject: string) {
    await this.assertLinked(client, subject);
    const memberOf = (await this.members.findBy({ subject })).map((m) => m.tripId);
    if (!memberOf.length) return [];
    const trips = await this.trips.find({ where: { id: In(memberOf) }, order: { startDate: 'DESC' } });
    const links = trips.length ? await this.links.findBy({ tripId: In(trips.map((t) => t.id)) }) : [];
    return trips
      .filter((trip) => !trip.deletedAt || links.some((l) => l.tripId === trip.id && l.platform === client))
      .map((trip) => this.view(trip, client, links.filter((l) => l.tripId === trip.id)));
  }

  /** The calling app forgets its link to a shared trip that was deleted elsewhere. */
  async unlink(client: string, subject: string, localId: string) {
    await this.assertLinked(client, subject);
    await this.links.delete({ platform: client, localId });
    return { unlinked: true };
  }

  private clean(fields: SharedTripFields): Partial<CoreTrip> {
    // Only the fields an app sends are changed, so one app never blanks what only the other knows
    // (e.g. GoCity has no notes, SmartTravel has no cover image).
    const text = (value: string | null | undefined, max: number) => (value?.trim() ? value.trim().slice(0, max) : null);
    const date = (value: string | null | undefined) => (value && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : null);
    const out: Partial<CoreTrip> = { title: text(fields.title, 150) ?? 'Trip' };
    if (fields.destination !== undefined) out.destination = text(fields.destination, 200);
    if (fields.country !== undefined) out.country = text(fields.country, 100);
    if (fields.startDate !== undefined) out.startDate = date(fields.startDate);
    if (fields.endDate !== undefined) out.endDate = date(fields.endDate);
    if (fields.travelers !== undefined && fields.travelers !== null) out.travelers = Math.max(1, Math.min(1000, Math.round(Number(fields.travelers) || 1)));
    if (fields.coverUrl !== undefined) out.coverUrl = fields.coverUrl && /^https?:\/\//.test(fields.coverUrl) ? fields.coverUrl.slice(0, 1024) : null;
    if (fields.notes !== undefined) out.notes = text(fields.notes, 5000);
    if (fields.budgetTotal !== undefined) out.budgetTotal = fields.budgetTotal != null && Number(fields.budgetTotal) >= 0 ? Math.round(Number(fields.budgetTotal) * 100) / 100 : null;
    if (fields.currency !== undefined) out.currency = fields.currency && /^[A-Za-z]{3}$/.test(fields.currency) ? fields.currency.toUpperCase() : null;
    return out;
  }

  private view(trip: CoreTrip, client: string, links: CoreTripLink[]) {
    return {
      id: trip.id,
      title: trip.title,
      destination: trip.destination,
      country: trip.country,
      startDate: trip.startDate,
      endDate: trip.endDate,
      travelers: trip.travelers,
      coverUrl: trip.coverUrl,
      notes: trip.notes,
      budgetTotal: trip.budgetTotal,
      currency: trip.currency,
      version: trip.version,
      updatedBy: trip.updatedBy,
      updatedAt: trip.updatedAt,
      deleted: Boolean(trip.deletedAt),
      /** The calling app's local trip id, when this trip is in that app. */
      localId: links.find((l) => l.platform === client)?.localId ?? null,
      /** Apps that have this trip. */
      platforms: [...new Set(links.map((l) => l.platform))],
    };
  }

  private async assertLinked(client: string, subject: string) {
    if (!(await this.identity.isLinked(subject, client))) {
      throw new ForbiddenException({ code: 'SUBJECT_NOT_LINKED', message: 'This traveler has not signed in to this app through TravelerCore yet.' });
    }
  }

  private async assertMember(trip: CoreTrip, subject: string) {
    if (trip.ownerSubject === subject) return;
    if (!(await this.members.existsBy({ tripId: trip.id, subject }))) throw new ForbiddenException({ code: 'NOT_A_TRIP_MEMBER', message: 'This traveler is not a member of this trip.' });
  }
}
