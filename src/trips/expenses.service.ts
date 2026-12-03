import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { In, IsNull, Repository } from 'typeorm';
import { IdentityService } from '../identity/identity.service';
import { CoreExpense } from './expense.entity';
import { CoreTrip, CoreTripLink, CoreTripMember } from './trip.entities';

export type SharedExpenseFields = {
  /** The trip, as a shared trip id or as the calling app's own trip id. Both empty = no trip. */
  tripId?: string | null;
  localTripId?: string | null;
  amount: number;
  currency?: string | null;
  tripAmount?: number | null;
  tripCurrency?: string | null;
  category?: string | null;
  categoryColor?: string | null;
  shop?: string | null;
  description?: string | null;
  spentAt: string;
  placeId?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  mapsUri?: string | null;
  scanned?: boolean;
};

/**
 * Shared expenses. The app that adds an expense owns it (keyed by app + local id); every member of
 * the expense's trip can read it from any app linked to them.
 */
@Injectable()
export class ExpensesService {
  constructor(
    private readonly identity: IdentityService,
    @InjectRepository(CoreExpense) private readonly expenses: Repository<CoreExpense>,
    @InjectRepository(CoreTrip) private readonly trips: Repository<CoreTrip>,
    @InjectRepository(CoreTripMember) private readonly members: Repository<CoreTripMember>,
    @InjectRepository(CoreTripLink) private readonly links: Repository<CoreTripLink>,
  ) {}

  /** Creates or updates the shared copy of the caller's expense `localId`. */
  async upsert(client: string, subject: string, localId: string, fields: SharedExpenseFields) {
    await this.assertLinked(client, subject);
    const tripId = await this.resolveTrip(client, subject, fields.tripId, fields.localTripId);
    const values = this.clean(fields);
    let expense = await this.expenses.findOneBy({ platform: client, localId });
    if (expense) {
      if (expense.ownerSubject !== subject) throw new ForbiddenException({ code: 'NOT_EXPENSE_OWNER', message: 'This expense belongs to another traveler.' });
      Object.assign(expense, values, { tripId, deletedAt: null });
      expense.version += 1;
    } else {
      expense = this.expenses.create({ id: randomUUID(), ownerSubject: subject, platform: client, localId, tripId, scanned: false, ...values, version: 1, deletedAt: null });
    }
    await this.expenses.save(expense);
    return this.view(expense, subject);
  }

  /** The caller deleted its expense. */
  async remove(client: string, subject: string, localId: string) {
    await this.assertLinked(client, subject);
    const expense = await this.expenses.findOneBy({ platform: client, localId });
    if (!expense || expense.deletedAt) return { deleted: false };
    if (expense.ownerSubject !== subject) throw new ForbiddenException({ code: 'NOT_EXPENSE_OWNER', message: 'This expense belongs to another traveler.' });
    expense.deletedAt = new Date();
    expense.version += 1;
    await this.expenses.save(expense);
    return { deleted: true };
  }

  /** All expenses of a trip (every member's), with totals. The trip may be given by either id. */
  async forTrip(client: string, subject: string, tripId?: string | null, localTripId?: string | null) {
    await this.assertLinked(client, subject);
    const id = await this.resolveTrip(client, subject, tripId, localTripId);
    if (!id) throw new NotFoundException({ code: 'TRIP_NOT_FOUND', message: 'This trip is not shared yet.' });
    const trip = await this.trips.findOneByOrFail({ id });
    const rows = await this.expenses.find({ where: { tripId: id, deletedAt: IsNull() }, order: { spentAt: 'DESC' } });
    const currency = trip.currency;
    let spent = 0;
    let unconverted = 0;
    const byCurrency: Record<string, number> = {};
    for (const row of rows) {
      const code = row.currency ?? '???';
      byCurrency[code] = Math.round(((byCurrency[code] ?? 0) + row.amount) * 100) / 100;
      if (currency && row.currency === currency) spent += row.amount;
      else if (currency && row.tripCurrency === currency && row.tripAmount != null) spent += row.tripAmount;
      else unconverted++;
    }
    return {
      trip: { id: trip.id, title: trip.title, budgetTotal: trip.budgetTotal, currency, startDate: trip.startDate, endDate: trip.endDate },
      totals: {
        /** Sum in the trip's currency (null when the trip has no currency). */
        spent: currency ? Math.round(spent * 100) / 100 : null,
        remaining: currency && trip.budgetTotal != null ? Math.round((trip.budgetTotal - spent) * 100) / 100 : null,
        /** Expenses left out of `spent` because they could not be converted. */
        unconverted,
        byCurrency,
        count: rows.length,
      },
      expenses: rows.map((row) => this.view(row, subject)),
    };
  }

  /**
   * The traveler's own expenses plus every expense on the trips they own or are a member of
   * (newest first), so each app shows a trip's full spending like GoCity's group budget does.
   */
  async list(client: string, subject: string) {
    await this.assertLinked(client, subject);
    const owned = await this.trips.find({ where: { ownerSubject: subject, deletedAt: IsNull() }, select: { id: true } });
    const joined = await this.members.find({ where: { subject }, select: { tripId: true } });
    const tripIds = [...new Set([...owned.map((t) => t.id), ...joined.map((m) => m.tripId)])];
    const rows = await this.expenses.find({
      where: [
        { ownerSubject: subject, deletedAt: IsNull() },
        ...(tripIds.length ? [{ tripId: In(tripIds), deletedAt: IsNull() }] : []),
      ],
      order: { spentAt: 'DESC' },
      take: 2000,
    });
    const tripLinks = rows.some((r) => r.tripId) ? await this.links.findBy({ tripId: In([...new Set(rows.map((r) => r.tripId).filter(Boolean))] as string[]), platform: client }) : [];
    return rows.map((row) => ({ ...this.view(row, subject), localTripId: tripLinks.find((l) => l.tripId === row.tripId)?.localId ?? null }));
  }

  private async resolveTrip(client: string, subject: string, tripId?: string | null, localTripId?: string | null) {
    let id = tripId || null;
    if (!id && localTripId) id = (await this.links.findOneBy({ platform: client, localId: String(localTripId) }))?.tripId ?? null;
    if (!id) return null;
    const trip = await this.trips.findOneBy({ id });
    if (!trip || trip.deletedAt) return null;
    if (trip.ownerSubject !== subject && !(await this.members.existsBy({ tripId: id, subject }))) {
      throw new ForbiddenException({ code: 'NOT_A_TRIP_MEMBER', message: 'This traveler is not a member of this trip.' });
    }
    return id;
  }

  private clean(f: SharedExpenseFields): Partial<CoreExpense> {
    const text = (v: string | null | undefined, max: number) => (v?.trim() ? v.trim().slice(0, max) : null);
    const code = (v: string | null | undefined) => (v && /^[A-Za-z]{3}$/.test(v) ? v.toUpperCase() : null);
    const money = (v: number | null | undefined) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);
    const coord = (v: number | null | undefined, limit: number) => (v == null || !Number.isFinite(Number(v)) || Math.abs(Number(v)) > limit ? null : Number(v));
    const spentAt = new Date(f.spentAt);
    return {
      amount: money(f.amount) ?? 0,
      currency: code(f.currency),
      tripAmount: money(f.tripAmount),
      tripCurrency: code(f.tripCurrency),
      category: text(f.category, 100),
      categoryColor: text(f.categoryColor, 20),
      shop: text(f.shop, 255),
      description: text(f.description, 500),
      spentAt: Number.isNaN(spentAt.getTime()) ? new Date() : spentAt,
      placeId: text(f.placeId, 255),
      address: text(f.address, 500),
      latitude: coord(f.latitude, 90),
      longitude: coord(f.longitude, 180),
      mapsUri: f.mapsUri && /^https?:\/\//.test(f.mapsUri) ? f.mapsUri.slice(0, 1024) : null,
      ...(f.scanned === undefined ? {} : { scanned: Boolean(f.scanned) }),
    };
  }

  private view(e: CoreExpense, subject: string) {
    return {
      id: e.id, ownerSubject: e.ownerSubject, tripId: e.tripId, amount: e.amount, currency: e.currency, tripAmount: e.tripAmount, tripCurrency: e.tripCurrency,
      category: e.category, categoryColor: e.categoryColor, shop: e.shop, description: e.description, spentAt: e.spentAt,
      placeId: e.placeId, address: e.address, latitude: e.latitude, longitude: e.longitude, mapsUri: e.mapsUri, scanned: e.scanned,
      platform: e.platform, localId: e.localId, version: e.version, updatedAt: e.updatedAt,
      /** True when the traveler asking added it. */
      mine: e.ownerSubject === subject,
    };
  }

  private async assertLinked(client: string, subject: string) {
    if (!(await this.identity.isLinked(subject, client))) {
      throw new ForbiddenException({ code: 'SUBJECT_NOT_LINKED', message: 'This traveler has not signed in to this app through TravelerCore yet.' });
    }
  }
}
