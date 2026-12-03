#!/usr/bin/env node
/**
 * One-off cleanup: removes duplicate shared trips (same traveler, same name, same start and end
 * dates), e.g. the two "Paris trip" and "7aj" cards left over from before the sync handled twins.
 *
 * Usage (from the TravelerCore folder):
 *   node scripts/dedupe-trips.js            # dry run: only prints what it would do
 *   node scripts/dedupe-trips.js --apply    # makes the changes
 * Options: --gocity=<path> --smarttravel=<path> (same as merge-trips.js)
 *
 * Works on TravelerCore trips owned by the traveler. In each group of duplicates it keeps the Core
 * trip linked to the most apps (then the oldest id). For every other trip in the group:
 *  - an app trip is re-linked to the kept trip when the kept trip has no trip in that app yet;
 *  - otherwise the app trip is removed: SmartTravel archives it (its expenses move to the kept
 *    SmartTravel trip first), GoCity soft-deletes it. Both get the "sync stopped" marker (-1);
 *  - the duplicate Core trip is soft-deleted.
 * Trips shared with you by someone else are never touched. Safe to run more than once.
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

const norm = (v) => (v ?? '').toString().trim().toLowerCase().replace(/\s+/g, ' ');
const day = (v) => (v ? String(v).slice(0, 10) : null);

async function main() {
  console.log(APPLY ? 'APPLY mode: changes will be written.\n' : 'DRY RUN: nothing will be changed. Add --apply to make the changes.\n');
  const core = await connect({
    host: coreEnv.TRAVELER_CORE_DB_HOST ?? coreEnv.DB_HOST, port: coreEnv.TRAVELER_CORE_DB_PORT ?? coreEnv.DB_PORT,
    user: coreEnv.TRAVELER_CORE_DB_USERNAME ?? coreEnv.DB_USERNAME, password: coreEnv.TRAVELER_CORE_DB_PASSWORD ?? coreEnv.DB_PASSWORD,
  }, coreEnv.TRAVELER_CORE_DB_NAME ?? coreEnv.DB_NAME);
  const go = await connect({ host: goEnv.DB_HOST, port: goEnv.DB_PORT, user: goEnv.DB_USERNAME, password: goEnv.DB_PASSWORD }, goEnv.DB_DATABASE);
  const st = await connect({ host: stEnv.DB_HOST, port: stEnv.DB_PORT, user: stEnv.DB_USERNAME, password: stEnv.DB_PASSWORD }, stEnv.DB_NAME);

  const stats = { groups: 0, removedCore: 0, relinked: 0, removedGo: 0, archivedSt: 0, movedExpenses: 0, skipped: 0 };
  try {
    const [trips] = await core.query('SELECT id, owner_subject, title, start_date, end_date, version FROM traveler_core_trips WHERE deleted_at IS NULL');
    const [links] = await core.query('SELECT id, trip_id, platform, local_id FROM traveler_core_trip_links WHERE platform IN (?, ?)', [GO, ST]);
    const linksOf = (tripId) => links.filter((l) => l.trip_id === tripId);

    const groups = new Map();
    for (const t of trips) {
      if (!t.start_date || !t.end_date || !norm(t.title)) continue;
      const key = [t.owner_subject, norm(t.title), day(t.start_date), day(t.end_date)].join('|');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }

    for (const group of groups.values()) {
      if (group.length < 2) continue;
      stats.groups++;
      const ranked = [...group].sort((a, b) => {
        const la = new Set(linksOf(a.id).map((l) => l.platform)).size;
        const lb = new Set(linksOf(b.id).map((l) => l.platform)).size;
        return lb - la || String(a.id).localeCompare(String(b.id));
      });
      const keep = ranked[0];
      const keepLinks = linksOf(keep.id);
      let keepGo = keepLinks.find((l) => l.platform === GO)?.local_id ?? null;
      let keepSt = keepLinks.find((l) => l.platform === ST)?.local_id ?? null;
      console.log(`"${keep.title}" (${day(keep.start_date)} → ${day(keep.end_date)}): ${group.length} copies, keeping Core trip ${keep.id} (GoCity #${keepGo ?? '-'}, SmartTravel ${keepSt ?? '-'})`);

      for (const extra of ranked.slice(1)) {
        const extraLinks = linksOf(extra.id);
        const goLink = extraLinks.find((l) => l.platform === GO);
        const stLink = extraLinks.find((l) => l.platform === ST);
        const actions = [];
        if (goLink) actions.push(keepGo ? `remove GoCity trip #${goLink.local_id}` : `re-link GoCity trip #${goLink.local_id} to the kept trip`);
        if (stLink) actions.push(keepSt ? `archive SmartTravel trip ${stLink.local_id} (expenses move to ${keepSt})` : `re-link SmartTravel trip ${stLink.local_id} to the kept trip`);
        console.log(`  - Core trip ${extra.id}: ${[...actions, 'delete this Core copy'].join('; ')}`);
        if (!APPLY) {
          if (goLink && !keepGo) keepGo = goLink.local_id;
          if (stLink && !keepSt) keepSt = stLink.local_id;
          stats.removedCore++;
          continue;
        }
        try {
          if (goLink) {
            if (!keepGo) {
              await core.query('UPDATE traveler_core_trip_links SET trip_id = ? WHERE id = ?', [keep.id, goLink.id]);
              await go.query('UPDATE trips SET core_trip_id = ?, core_trip_version = ? WHERE id = ?', [keep.id, keep.version, goLink.local_id]);
              keepGo = goLink.local_id; stats.relinked++;
            } else {
              await core.query('DELETE FROM traveler_core_trip_links WHERE id = ?', [goLink.id]);
              await go.query('UPDATE trips SET deleted_at = NOW(), core_trip_id = NULL, core_trip_version = ? WHERE id = ? AND deleted_at IS NULL', [SYNC_STOPPED, goLink.local_id]);
              stats.removedGo++;
            }
          }
          if (stLink) {
            if (!keepSt) {
              await core.query('UPDATE traveler_core_trip_links SET trip_id = ? WHERE id = ?', [keep.id, stLink.id]);
              await st.query('UPDATE trips SET coreTripId = ?, coreTripVersion = ? WHERE id = ?', [keep.id, keep.version, stLink.local_id]);
              keepSt = stLink.local_id; stats.relinked++;
            } else {
              const [moved] = await st.query('UPDATE expenses SET tripId = ? WHERE tripId = ?', [keepSt, stLink.local_id]);
              stats.movedExpenses += moved.affectedRows ?? 0;
              await core.query('DELETE FROM traveler_core_trip_links WHERE id = ?', [stLink.id]);
              await st.query("UPDATE trips SET status = 'archived', coreTripId = NULL, coreTripVersion = ? WHERE id = ?", [SYNC_STOPPED, stLink.local_id]);
              stats.archivedSt++;
            }
          }
          const [[{ n }]] = await core.query('SELECT COUNT(*) AS n FROM traveler_core_trip_links WHERE trip_id = ?', [extra.id]);
          if (Number(n) === 0) {
            await core.query('UPDATE traveler_core_trips SET deleted_at = NOW(), version = version + 1, updated_by = ? WHERE id = ?', ['dedupe-script', extra.id]);
            stats.removedCore++;
          } else {
            console.log(`    Core trip ${extra.id} is still linked to another app, left in place.`);
            stats.skipped++;
          }
        } catch (error) {
          console.error(`    Failed: ${error.message}`);
          stats.skipped++;
        }
      }
    }
  } finally {
    await Promise.all([core.end(), go.end(), st.end()]);
  }
  console.log(`\nDuplicate groups: ${stats.groups}. ${APPLY ? 'Removed' : 'Would remove'} ${stats.removedCore} duplicate Core trip(s).`);
  if (APPLY) console.log(`Re-linked: ${stats.relinked}. GoCity trips removed: ${stats.removedGo}. SmartTravel trips archived: ${stats.archivedSt}. Expenses moved: ${stats.movedExpenses}. Skipped: ${stats.skipped}.`);
  else if (stats.removedCore) console.log('Run again with --apply to make these changes.');
}

main().catch((error) => { console.error(error); process.exit(1); });
