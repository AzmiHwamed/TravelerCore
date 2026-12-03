#!/usr/bin/env node
/**
 * One-off: copies the expenses that already exist in SmartTravel and GoCity into TravelerCore
 * (shared expenses), so each app shows the other app's expenses from now on.
 *
 * Usage (from the TravelerCore folder; start every app once first so the new columns exist):
 *   node scripts/migrate-expenses.js            # dry run: only prints what it would do
 *   node scripts/migrate-expenses.js --apply    # makes the changes
 * Options: --gocity=<path> --smarttravel=<path> (same as merge-trips.js)
 *
 * - Only travelers linked to TravelerCore, and only expenses added in that app (not ones it
 *   already copied from the other app). Expenses already shared are skipped: safe to run again.
 * - SmartTravel: an expense goes to the shared trip of its trip, or of the trip covering its date.
 * - GoCity: only expenses of trips that are shared (run the trip sync / merge-trips.js first).
 * - Copying the other way (GoCity expenses into SmartTravel and back) happens in the apps on the
 *   next expense list / trip view, exactly like for new expenses.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const opt = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const CORE_DIR = path.resolve(__dirname, '..');
const GOCITY_DIR = path.resolve(CORE_DIR, opt('gocity', '../TravalerCore-SubPlatforms/GoCity-Backend'));
const SMART_DIR = path.resolve(CORE_DIR, opt('smarttravel', '../TravalerCore-SubPlatforms/SmartTravelBackend'));
const SYNC_STOPPED = -1;

function readEnv(...files) {
  const env = {};
  for (const file of files.reverse()) { // later files have lower priority
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let value = m[2];
      if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, '');
      env[m[1]] = value;
    }
  }
  return env;
}

const coreEnv = readEnv(path.join(CORE_DIR, '.env'), path.resolve(CORE_DIR, '../smarttravel-new/.env'));
const goEnv = readEnv(path.join(GOCITY_DIR, '.env'));
const stEnv = readEnv(path.join(SMART_DIR, '.env'));
for (const [name, env, dir] of [['GoCity', goEnv, GOCITY_DIR], ['SmartTravel', stEnv, SMART_DIR]]) {
  if (!Object.keys(env).length) { console.error(`No .env found for ${name} in ${dir}. Pass --${name.toLowerCase()}=<folder>.`); process.exit(1); }
}

const clientName = (credential, fallback) => (credential ? credential.split(':', 1)[0] : fallback);
const GO = clientName(goEnv.TRAVELER_CORE_CLIENT, 'gocity');
const ST = clientName(stEnv.TRAVELER_CORE_CLIENT, 'smarttravel');

const connect = (env, database) => mysql.createConnection({
  host: env.host || 'localhost', port: Number(env.port || 3306), user: env.user, password: env.password ?? '',
  database, dateStrings: true, charset: 'utf8mb4',
});

const day = (v) => (v ? String(v).slice(0, 10) : null);
const money = (v) => Math.round(Number(v || 0) * 100) / 100;
const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

async function hasColumns(db, table, columns) {
  const [rows] = await db.query(`SHOW COLUMNS FROM \`${table}\``);
  const names = new Set(rows.map((r) => r.Field));
  return columns.filter((c) => !names.has(c));
}

async function main() {
  console.log(APPLY ? 'APPLY mode: changes will be written.\n' : 'DRY RUN: nothing will be changed. Add --apply to make the changes.\n');
  const core = await connect({
    host: coreEnv.TRAVELER_CORE_DB_HOST ?? coreEnv.DB_HOST, port: coreEnv.TRAVELER_CORE_DB_PORT ?? coreEnv.DB_PORT,
    user: coreEnv.TRAVELER_CORE_DB_USERNAME ?? coreEnv.DB_USERNAME, password: coreEnv.TRAVELER_CORE_DB_PASSWORD ?? coreEnv.DB_PASSWORD,
  }, coreEnv.TRAVELER_CORE_DB_NAME ?? coreEnv.DB_NAME);
  const go = await connect({ host: goEnv.DB_HOST, port: goEnv.DB_PORT, user: goEnv.DB_USERNAME, password: goEnv.DB_PASSWORD }, goEnv.DB_DATABASE);
  const st = await connect({ host: stEnv.DB_HOST, port: stEnv.DB_PORT, user: stEnv.DB_USERNAME, password: stEnv.DB_PASSWORD }, stEnv.DB_NAME);
  const stats = { stSeen: 0, stShared: 0, stAlready: 0, stSkipped: 0, goSeen: 0, goShared: 0, goAlready: 0, goNoTrip: 0 };
  try {
    const missing = [
      ...(await hasColumns(core, 'traveler_core_expenses', ['platform', 'local_id']).catch(() => ['traveler_core_expenses table'])).map((c) => `TravelerCore: ${c}`),
      ...(await hasColumns(st, 'expenses', ['origin', 'coreSyncedAt'])).map((c) => `SmartTravel expenses.${c}`),
      ...(await hasColumns(go, 'trip_expenses', ['origin', 'core_expense_id', 'core_expense_version', 'core_synced_at'])).map((c) => `GoCity trip_expenses.${c}`),
    ];
    if (missing.length) {
      console.error(`Missing: ${missing.join(', ')}.\nStart TravelerCore, SmartTravel and GoCity once (or run their migrations), then run this again.`);
      process.exitCode = 1;
      return;
    }

    const [existing] = await core.query('SELECT platform, local_id FROM traveler_core_expenses');
    const shared = new Set(existing.map((e) => `${e.platform}:${e.local_id}`));
    const [links] = await core.query('SELECT trip_id, platform, local_id FROM traveler_core_trip_links WHERE platform IN (?, ?)', [GO, ST]);
    const coreTripOf = (platform, localId) => links.find((l) => l.platform === platform && l.local_id === String(localId))?.trip_id ?? null;
    const [[{ dbNow }]] = await core.query('SELECT NOW() AS dbNow');
    void dbNow;

    const insert = async (row) => {
      await core.query('INSERT INTO traveler_core_expenses SET ?', [{
        id: randomUUID(), version: 1, created_at: new Date(), updated_at: new Date(), deleted_at: null, ...row,
      }]);
    };

    // ── SmartTravel ──
    const [stUsers] = await st.query('SELECT id, travelerCoreSubject AS subject FROM users WHERE travelerCoreSubject IS NOT NULL');
    for (const user of stUsers) {
      const [trips] = await st.query("SELECT t.id, t.startDate, t.endDate, t.status, c.code AS currency FROM trips t LEFT JOIN currencies c ON c.id = t.currencyId WHERE t.userId = ?", [user.id]);
      const [rows] = await st.query(
        `SELECT e.id, e.amount, e.description, e.shop, e.date, e.tripId, e.googlePlaceId, e.merchantAddress, e.merchantLatitude, e.merchantLongitude,
                e.googleMapsUri, e.merchantMatchConfidence, c.code AS currency, cat.name AS category, cat.color AS categoryColor
           FROM expenses e LEFT JOIN currencies c ON c.id = e.currencyId LEFT JOIN expense_categories cat ON cat.id = e.categoryId
          WHERE e.userId = ? AND e.origin IS NULL`, [user.id]);
      for (const e of rows) {
        stats.stSeen++;
        if (shared.has(`${ST}:${e.id}`)) { stats.stAlready++; continue; }
        const d = day(e.date instanceof Date ? e.date.toISOString() : e.date);
        const trip = e.tripId ? trips.find((t) => t.id === e.tripId)
          : trips.filter((t) => t.status !== 'archived' && day(t.startDate) <= d && d <= day(t.endDate)).sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)))[0];
        const tripId = trip ? coreTripOf(ST, trip.id) : null;
        if (trip && !tripId) { stats.stSkipped++; console.log(`- SmartTravel expense ${e.id}: its trip is not shared yet, left for the app to send later.`); continue; }
        stats.stShared++;
        console.log(`+ SmartTravel ${d} ${money(e.amount)} ${e.currency ?? ''} "${e.shop || e.description || e.category || 'Expense'}"${tripId ? ` → trip ${tripId}` : ''}`);
        if (!APPLY) continue;
        await insert({
          owner_subject: user.subject, trip_id: tripId, platform: ST, local_id: String(e.id),
          amount: money(e.amount), currency: e.currency ?? null,
          trip_amount: trip && trip.currency && trip.currency === e.currency ? money(e.amount) : null, trip_currency: trip?.currency ?? null,
          category: e.category ? String(e.category).slice(0, 100) : null, category_color: e.categoryColor ? String(e.categoryColor).slice(0, 20) : null,
          shop: e.shop ? String(e.shop).slice(0, 255) : null, description: e.description ? String(e.description).slice(0, 500) : null,
          spent_at: new Date(e.date), place_id: e.googlePlaceId ?? null, address: e.merchantAddress ? String(e.merchantAddress).slice(0, 500) : null,
          latitude: numOrNull(e.merchantLatitude), longitude: numOrNull(e.merchantLongitude), maps_uri: e.googleMapsUri ?? null,
          scanned: e.merchantMatchConfidence != null ? 1 : 0,
        });
        await st.query('UPDATE expenses SET coreSyncedAt = NOW() WHERE id = ?', [e.id]);
      }
    }

    // ── GoCity ──
    const [goUsers] = await go.query('SELECT id, traveler_core_subject AS subject FROM users WHERE traveler_core_subject IS NOT NULL AND deleted_at IS NULL');
    const subjectOf = new Map(goUsers.map((u) => [u.id, u.subject]));
    const [goRows] = await go.query(
      `SELECT x.id, x.trip_id, x.title, x.amount, x.currency, x.category, x.date, x.created_by_id, t.owner_id, t.currency AS trip_currency, t.start_date
         FROM trip_expenses x JOIN trips t ON t.id = x.trip_id
        WHERE x.origin IS NULL AND x.deleted_at IS NULL AND t.deleted_at IS NULL`);
    for (const x of goRows) {
      const subject = subjectOf.get(x.created_by_id) ?? subjectOf.get(x.owner_id);
      if (!subject) continue;
      stats.goSeen++;
      if (shared.has(`${GO}:${x.id}`)) { stats.goAlready++; continue; }
      const tripId = coreTripOf(GO, x.trip_id);
      if (!tripId) { stats.goNoTrip++; continue; }
      const d = day(x.date) ?? day(x.start_date);
      const currency = x.currency ?? x.trip_currency ?? null;
      stats.goShared++;
      console.log(`+ GoCity ${d} ${money(x.amount)} ${currency ?? ''} "${x.title}" → trip ${tripId}`);
      if (!APPLY) continue;
      const id = randomUUID();
      await core.query('INSERT INTO traveler_core_expenses SET ?', [{
        id, version: 1, created_at: new Date(), updated_at: new Date(), deleted_at: null,
        owner_subject: subject, trip_id: tripId, platform: GO, local_id: String(x.id),
        amount: money(x.amount), currency, trip_amount: null, trip_currency: null,
        category: x.category ?? null, category_color: null, shop: null, description: String(x.title).slice(0, 500),
        spent_at: new Date(`${d}T12:00:00Z`), place_id: null, address: null, latitude: null, longitude: null, maps_uri: null, scanned: 0,
      }]);
      await go.query('UPDATE trip_expenses SET core_expense_id = ?, core_expense_version = 1, updated_at = updated_at, core_synced_at = updated_at WHERE id = ?', [id, x.id]);
    }
  } finally {
    await Promise.all([core.end(), go.end(), st.end()]);
  }
  console.log(`\nSmartTravel: ${stats.stSeen} expense(s); ${APPLY ? 'shared' : 'would share'} ${stats.stShared}, already shared ${stats.stAlready}, waiting for their trip ${stats.stSkipped}.`);
  console.log(`GoCity: ${stats.goSeen} expense(s); ${APPLY ? 'shared' : 'would share'} ${stats.goShared}, already shared ${stats.goAlready}, trip not shared ${stats.goNoTrip}.`);
  if (!APPLY && (stats.stShared || stats.goShared)) console.log('Run again with --apply to make these changes.');
  else if (APPLY) console.log('Open each app once: each copies the other app\'s expenses in on the next expense list / trip view.');
}

main().catch((error) => { console.error(error); process.exit(1); });
