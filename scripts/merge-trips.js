#!/usr/bin/env node
/**
 * One-off: merge trips that already exist in BOTH GoCity and SmartTravel into one shared
 * TravelerCore trip, so they sync from now on instead of showing up as "From GoCity" /
 * "From SmartTravel" duplicates.
 *
 * Usage (from the TravelerCore folder):
 *   node scripts/merge-trips.js            # dry run: only prints what it would do
 *   node scripts/merge-trips.js --apply    # makes the changes
 * Options:
 *   --gocity=<path>       GoCity-Backend folder      (default ../TravalerCore-SubPlatforms/GoCity-Backend)
 *   --smarttravel=<path>  SmartTravelBackend folder  (default ../TravalerCore-SubPlatforms/SmartTravelBackend)
 *
 * Reads the database settings from each app's .env (Core: .env, then ../smarttravel-new/.env like
 * the Core app does). Safe to run more than once: trips already merged are skipped.
 *
 * Two trips are "the same trip" when they belong to the same traveler (same TravelerCore subject),
 * have the same start and end dates, and the same city/destination or the same name. When a trip
 * has more than one possible match it is reported and left alone. Trips deleted in either app
 * (GoCity soft-deleted, SmartTravel archived, or sync stopped) are left alone.
 *
 * What a merge does: both trips get linked to ONE Core trip (an existing one when there is one,
 * otherwise a new one). A second Core trip that only duplicated it is soft-deleted. Each app keeps
 * its own trip details; empty shared fields (notes, budget) are filled from the other app. The next
 * edit in either app then syncs to the other one.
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

const norm = (v) => (v ?? '').toString().trim().toLowerCase();
const sameText = (a, b) => { a = norm(a); b = norm(b); return Boolean(a && b && (a === b || a.includes(b) || b.includes(a))); };
const day = (v) => (v ? String(v).slice(0, 10) : null);
const isMatch = (g, s) => day(g.start_date) === day(s.startDate) && day(g.end_date) === day(s.endDate)
  && (sameText(g.city, s.destination) || sameText(g.name, s.name));

async function main() {
  console.log(APPLY ? 'APPLY mode: changes will be written.\n' : 'DRY RUN: nothing will be changed. Add --apply to make the changes.\n');
  const core = await connect({
    host: coreEnv.TRAVELER_CORE_DB_HOST ?? coreEnv.DB_HOST, port: coreEnv.TRAVELER_CORE_DB_PORT ?? coreEnv.DB_PORT,
    user: coreEnv.TRAVELER_CORE_DB_USERNAME ?? coreEnv.DB_USERNAME, password: coreEnv.TRAVELER_CORE_DB_PASSWORD ?? coreEnv.DB_PASSWORD,
  }, coreEnv.TRAVELER_CORE_DB_NAME ?? coreEnv.DB_NAME);
  const go = await connect({ host: goEnv.DB_HOST, port: goEnv.DB_PORT, user: goEnv.DB_USERNAME, password: goEnv.DB_PASSWORD }, goEnv.DB_DATABASE);
  const st = await connect({ host: stEnv.DB_HOST, port: stEnv.DB_PORT, user: stEnv.DB_USERNAME, password: stEnv.DB_PASSWORD }, stEnv.DB_NAME);

  const stats = { travelers: 0, pairs: 0, alreadyMerged: 0, merged: 0, ambiguous: 0, skipped: 0 };
  try {
    const [goUsers] = await go.query('SELECT id, traveler_core_subject AS subject FROM users WHERE traveler_core_subject IS NOT NULL AND deleted_at IS NULL');
    const [stUsers] = await st.query('SELECT id, travelerCoreSubject AS subject FROM users WHERE travelerCoreSubject IS NOT NULL');
    const stBySubject = new Map(stUsers.map((u) => [u.subject, u]));

    for (const goUser of goUsers) {
      const stUser = stBySubject.get(goUser.subject);
      if (!stUser) continue;
      stats.travelers++;
      const subject = goUser.subject;
      const [goTrips] = await go.query(
        'SELECT id, name, city, country, start_date, end_date, travelers_count, budget_per_person, currency, core_trip_id, core_trip_version FROM trips WHERE owner_id = ? AND deleted_at IS NULL',
        [goUser.id]);
      const [stTrips] = await st.query(
        'SELECT t.id, t.name, t.destination, t.country, t.notes, t.startDate, t.endDate, t.travelers, t.totalAmount, t.status, t.coreTripId, t.coreTripVersion, c.code AS currencyCode FROM trips t LEFT JOIN currencies c ON c.id = t.currencyId WHERE t.userId = ? AND t.status <> \'archived\'',
        [stUser.id]);

      for (const g of goTrips) {
        const candidates = stTrips.filter((s) => isMatch(g, s));
        if (!candidates.length) continue;
        const reverse = goTrips.filter((other) => isMatch(other, candidates[0]));
        const label = `"${g.name}" (${day(g.start_date)} → ${day(g.end_date)})`;
        if (candidates.length > 1 || reverse.length > 1) {
          stats.ambiguous++;
          console.log(`? ${label}: more than one possible match, left alone. GoCity trips ${reverse.map((t) => t.id).join(', ')}; SmartTravel trips ${candidates.map((t) => t.id).join(', ')}`);
          continue;
        }
        const s = candidates[0];
        stats.pairs++;
        const result = await mergePair(core, go, st, subject, g, s, label);
        stats[result]++;
      }
    }
  } finally {
    await Promise.all([core.end(), go.end(), st.end()]);
  }
  console.log(`\nTravelers in both apps: ${stats.travelers}. Matching trip pairs: ${stats.pairs}.`);
  console.log(`${APPLY ? 'Merged' : 'Would merge'}: ${stats.merged}. Already merged: ${stats.alreadyMerged}. Skipped: ${stats.skipped}. Ambiguous: ${stats.ambiguous}.`);
  if (!APPLY && stats.merged) console.log('Run again with --apply to make these changes.');
}

async function mergePair(core, go, st, subject, g, s, label) {
  const goLocal = String(g.id);
  const stLocal = String(s.id);
  if ((!g.core_trip_id && g.core_trip_version === SYNC_STOPPED) || (!s.coreTripId && s.coreTripVersion === SYNC_STOPPED)) {
    console.log(`- ${label}: deleted in one app (sync stopped), left alone.`);
    return 'skipped';
  }

  // Links are the source of truth; the local columns are a fallback (e.g. a run that stopped half way).
  const [links] = await core.query('SELECT trip_id, platform, local_id FROM traveler_core_trip_links WHERE (platform = ? AND local_id = ?) OR (platform = ? AND local_id = ?)', [GO, goLocal, ST, stLocal]);
  const goLink = links.find((l) => l.platform === GO)?.trip_id ?? null;
  const stLink = links.find((l) => l.platform === ST)?.trip_id ?? null;
  const ids = [...new Set([goLink, stLink, g.core_trip_id, s.coreTripId].filter(Boolean))];
  const [coreTrips] = ids.length ? await core.query('SELECT * FROM traveler_core_trips WHERE id IN (?)', [ids]) : [[]];
  const alive = (id) => coreTrips.find((t) => t.id === id && !t.deleted_at) ?? null;

  if (goLink && goLink === stLink && alive(goLink)) {
    const keep = alive(goLink);
    if (g.core_trip_id === keep.id && s.coreTripId === keep.id) return 'alreadyMerged';
    console.log(`~ ${label}: already linked in Core, ${APPLY ? 'fixing' : 'would fix'} the apps' link columns.`);
    if (APPLY) await writeLocals(go, st, g, s, keep);
    return 'merged';
  }

  const keep = alive(goLink) ?? alive(stLink) ?? alive(g.core_trip_id) ?? alive(s.coreTripId);
  if (keep) {
    // Keep only if the Core trip is not linked to some OTHER local trip in either app.
    const [other] = await core.query('SELECT platform, local_id FROM traveler_core_trip_links WHERE trip_id = ? AND NOT ((platform = ? AND local_id = ?) OR (platform = ? AND local_id = ?))', [keep.id, GO, goLocal, ST, stLocal]);
    const clash = other.find((l) => l.platform === GO || l.platform === ST);
    if (clash) {
      console.log(`! ${label}: Core trip ${keep.id} is already linked to ${clash.platform} trip ${clash.local_id}, left alone.`);
      return 'skipped';
    }
  }
  const drop = [...new Set([goLink, stLink, g.core_trip_id, s.coreTripId])].filter((id) => id && id !== keep?.id && alive(id));
  console.log(`+ ${label}: GoCity #${g.id} + SmartTravel ${s.id} → ${keep ? `Core trip ${keep.id}` : 'a new Core trip'}${drop.length ? `; duplicate Core trip(s) ${drop.join(', ')} removed` : ''}.`);
  if (!APPLY) return 'merged';

  let kept;
  await core.beginTransaction();
  try {
    const goBudget = g.budget_per_person != null ? Math.round(Number(g.budget_per_person) * (g.travelers_count || 1) * 100) / 100 : null;
    if (keep) {
      // Fill only empty shared fields; no version bump, so neither app overwrites its own details.
      const fill = {};
      if (!keep.notes && s.notes) fill.notes = String(s.notes).slice(0, 5000);
      if (keep.budget_total == null) {
        if (s.totalAmount != null) { fill.budget_total = Number(s.totalAmount); fill.currency = s.currencyCode ?? keep.currency; }
        else if (goBudget != null) { fill.budget_total = goBudget; fill.currency = g.currency ?? keep.currency; }
      }
      if (!keep.destination && (g.city || s.destination)) fill.destination = String(g.city || s.destination).slice(0, 200);
      if (Object.keys(fill).length) await core.query('UPDATE traveler_core_trips SET ? WHERE id = ?', [fill, keep.id]);
      kept = { id: keep.id, version: keep.version };
    } else {
      const id = randomUUID();
      await core.query('INSERT INTO traveler_core_trips SET ?', [{
        id, owner_subject: subject, title: String(g.name || s.name || 'Trip').slice(0, 150),
        destination: (g.city || s.destination || null)?.slice(0, 200) ?? null, country: (g.country || s.country || null)?.slice(0, 100) ?? null,
        start_date: day(g.start_date), end_date: day(g.end_date), travelers: Math.max(1, g.travelers_count || s.travelers || 1),
        cover_url: null, notes: s.notes ? String(s.notes).slice(0, 5000) : null,
        budget_total: s.totalAmount != null ? Number(s.totalAmount) : goBudget, currency: s.totalAmount != null ? (s.currencyCode ?? null) : (g.currency ?? null),
        version: 1, updated_by: 'merge-script', deleted_at: null, created_at: new Date(), updated_at: new Date(),
      }]);
      kept = { id, version: 1 };
    }
    await core.query('INSERT IGNORE INTO traveler_core_trip_members (trip_id, subject) VALUES (?, ?)', [kept.id, subject]);
    await core.query('DELETE FROM traveler_core_trip_links WHERE (platform = ? AND local_id = ?) OR (platform = ? AND local_id = ?) OR (trip_id = ? AND platform IN (?, ?))', [GO, goLocal, ST, stLocal, kept.id, GO, ST]);
    await core.query('INSERT INTO traveler_core_trip_links (id, trip_id, platform, local_id, linked_at) VALUES (?, ?, ?, ?, NOW()), (?, ?, ?, ?, NOW())',
      [randomUUID(), kept.id, GO, goLocal, randomUUID(), kept.id, ST, stLocal]);
    for (const id of drop) {
      const [[{ n }]] = await core.query('SELECT COUNT(*) AS n FROM traveler_core_trip_links WHERE trip_id = ?', [id]);
      if (Number(n) === 0) await core.query('UPDATE traveler_core_trips SET deleted_at = NOW(), version = version + 1, updated_by = ? WHERE id = ?', ['merge-script', id]);
    }
    await core.commit();
  } catch (error) {
    await core.rollback();
    console.error(`  Failed, nothing changed for this pair: ${error.message}`);
    return 'skipped';
  }
  await writeLocals(go, st, g, s, kept);
  return 'merged';
}

async function writeLocals(go, st, g, s, kept) {
  await go.query('UPDATE trips SET core_trip_id = ?, core_trip_version = ? WHERE id = ?', [kept.id, kept.version, g.id]);
  await st.query('UPDATE trips SET coreTripId = ?, coreTripVersion = ? WHERE id = ?', [kept.id, kept.version, s.id]);
}

main().catch((error) => { console.error(error); process.exit(1); });
