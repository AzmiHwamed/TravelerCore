#!/usr/bin/env node
/**
 * Read-only: shows where a GoCity trip's expenses are in GoCity, TravelerCore and SmartTravel,
 * to find why an expense does not show in the other app. Changes nothing.
 * Usage (from the TravelerCore folder): node scripts/diagnose-expenses.js <GoCity trip id>
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const mysql = require('mysql2/promise');

const args = process.argv.slice(2);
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


const show = (title, rows) => { console.log(`\n== ${title} (${rows.length})`); if (rows.length) console.table(rows); };

async function main() {
  const goTripId = Number(args.find((a) => /^\d+$/.test(a)) ?? 0);
  if (!goTripId) { console.error('Usage: node scripts/diagnose-expenses.js <GoCity trip id>   (the number in localhost:5175/trips/<id>)'); process.exit(1); }
  const core = await connect({
    host: coreEnv.TRAVELER_CORE_DB_HOST ?? coreEnv.DB_HOST, port: coreEnv.TRAVELER_CORE_DB_PORT ?? coreEnv.DB_PORT,
    user: coreEnv.TRAVELER_CORE_DB_USERNAME ?? coreEnv.DB_USERNAME, password: coreEnv.TRAVELER_CORE_DB_PASSWORD ?? coreEnv.DB_PASSWORD,
  }, coreEnv.TRAVELER_CORE_DB_NAME ?? coreEnv.DB_NAME);
  const go = await connect({ host: goEnv.DB_HOST, port: goEnv.DB_PORT, user: goEnv.DB_USERNAME, password: goEnv.DB_PASSWORD }, goEnv.DB_DATABASE);
  const st = await connect({ host: stEnv.DB_HOST, port: stEnv.DB_PORT, user: stEnv.DB_USERNAME, password: stEnv.DB_PASSWORD }, stEnv.DB_NAME);
  try {
    console.log(`Client names: GoCity="${GO}", SmartTravel="${ST}"`);
    const [[gt]] = await go.query('SELECT id, owner_id, core_trip_id, core_trip_version, start_date, end_date, currency FROM trips WHERE id = ?', [goTripId]);
    if (!gt) { console.log('GoCity trip not found.'); return; }
    show('GoCity trip', [gt]);
    const [gx] = await go.query(
      `SELECT x.id, x.title, x.amount, x.currency, x.date, x.origin, x.core_expense_id, x.core_expense_version, x.core_synced_at, x.updated_at, x.created_by_id, u.traveler_core_subject AS creator_subject
         FROM trip_expenses x LEFT JOIN users u ON u.id = x.created_by_id WHERE x.trip_id = ? AND x.deleted_at IS NULL`, [goTripId]);
    show('GoCity expenses of this trip', gx);
    const [[owner]] = await go.query('SELECT id, traveler_core_subject AS subject FROM users WHERE id = ?', [gt.owner_id]);
    show('GoCity trip owner', owner ? [owner] : []);
    if (!gt.core_trip_id) { console.log('\n>> The GoCity trip is not shared (core_trip_id empty): its expenses never reach TravelerCore.'); return; }

    const [ct] = await core.query('SELECT id, title, owner_subject, start_date, end_date, currency, deleted_at FROM traveler_core_trips WHERE id = ?', [gt.core_trip_id]);
    show('Core trip', ct);
    const [links] = await core.query('SELECT platform, local_id FROM traveler_core_trip_links WHERE trip_id = ?', [gt.core_trip_id]);
    show('Core trip links', links);
    const [members] = await core.query('SELECT subject FROM traveler_core_trip_members WHERE trip_id = ?', [gt.core_trip_id]).catch(() => [[]]);
    show('Core trip members', members);
    const [cx] = await core.query('SELECT id, platform, local_id, owner_subject, amount, currency, spent_at, version, deleted_at FROM traveler_core_expenses WHERE trip_id = ?', [gt.core_trip_id]);
    show('Core expenses of this trip', cx);
    const [loose] = await core.query(`SELECT id, platform, local_id, trip_id, owner_subject, amount, spent_at FROM traveler_core_expenses WHERE platform = ? AND local_id IN (?)`, [GO, gx.length ? gx.map((x) => String(x.id)) : ['-']]);
    show('Core copies of these GoCity expenses (any trip)', loose);

    const stLink = links.find((l) => l.platform === ST);
    if (!stLink) { console.log(`\n>> No SmartTravel trip is linked to this shared trip (no "${ST}" link): SmartTravel cannot place these expenses on a trip.`); }
    else {
      const [stTrip] = await st.query('SELECT id, name, userId, status, startDate, endDate, coreTripId, coreTripVersion FROM trips WHERE id = ?', [stLink.local_id]);
      show('SmartTravel linked trip', stTrip);
    }
    const subjects = [...new Set([ct[0]?.owner_subject, ...members.map((m) => m.subject)].filter(Boolean))];
    const [stUsers] = subjects.length ? await st.query('SELECT id, email, travelerCoreSubject FROM users WHERE travelerCoreSubject IN (?)', [subjects]) : [[]];
    show('SmartTravel users on this trip', stUsers);
    const [stx] = cx.length ? await st.query('SELECT id, userId, tripId, shop, amount, date, origin, coreExpenseId, coreExpenseVersion FROM expenses WHERE coreExpenseId IN (?)', [cx.map((e) => e.id)]) : [[]];
    show('SmartTravel copies of the Core expenses', stx);

    // What SmartTravel gets when it asks TravelerCore for the traveler's expenses (the import's input).
    const subject = stUsers[0]?.travelerCoreSubject;
    if (subject && stEnv.TRAVELER_CORE_URL && stEnv.TRAVELER_CORE_CLIENT) {
      const url = `${stEnv.TRAVELER_CORE_URL.replace(/\/$/, '')}/api/internal/expenses/list`;
      try {
        const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-traveler-client': stEnv.TRAVELER_CORE_CLIENT }, body: JSON.stringify({ subject }) });
        const text = await res.text();
        console.log(`\n== TravelerCore expenses/list as SmartTravel: HTTP ${res.status}`);
        let list = null; try { list = JSON.parse(text); } catch { /* not JSON */ }
        if (!Array.isArray(list)) console.log(text.slice(0, 800));
        else console.table(list.map((e) => ({ id: e.id, platform: e.platform, ownerSubject: e.ownerSubject, localTripId: e.localTripId, category: e.category, amount: e.amount, currency: e.currency, version: e.version })));
      } catch (error) {
        console.log(`\n== TravelerCore expenses/list as SmartTravel failed: ${error.message} ${error.cause?.code ?? ''} ${error.cause?.message ?? ''} (${url})`);
        // "localhost" can resolve to IPv6 (::1) in Node while the server listens on IPv4 only.
        if (url.includes('localhost')) {
          const v4 = url.replace('localhost', '127.0.0.1');
          const res = await fetch(v4, { method: 'POST', headers: { 'content-type': 'application/json', 'x-traveler-client': stEnv.TRAVELER_CORE_CLIENT }, body: JSON.stringify({ subject }) })
            .then((r) => `HTTP ${r.status}`).catch((e) => `failed too: ${e.cause?.code ?? e.message}`);
          console.log(`   Same call to ${v4}: ${res}`);
        }
      }
    } else console.log('\n(SmartTravel .env has no TRAVELER_CORE_URL / TRAVELER_CORE_CLIENT: SmartTravel does not talk to TravelerCore at all.)');

    // Tries to save the GoCity expense the way SmartTravel's import does, then undoes it, to show any database error.
    const goRow = cx.find((e) => e.platform === GO);
    if (goRow && stUsers[0]) {
      const userId = stUsers[0].id;
      await st.beginTransaction();
      try {
        const [[cat]] = await st.query('SELECT id FROM expense_categories WHERE userId = ? LIMIT 1', [userId]);
        const [[cur]] = await st.query('SELECT id FROM currencies WHERE code = ?', [goRow.currency]);
        await st.query('INSERT INTO expenses SET ?', [{
          id: randomUUID(), amount: goRow.amount, description: null, date: new Date(goRow.spent_at), currencyId: cur?.id ?? null,
          categoryId: cat?.id, userId, tripId: stLink?.local_id ?? null, shop: 'test', origin: GO, coreExpenseId: goRow.id, coreExpenseVersion: goRow.version, coreSyncedAt: new Date(),
        }]);
        console.log('\n== Test save into SmartTravel: OK (undone). The database accepts it.');
      } catch (error) {
        console.log(`\n== Test save into SmartTravel FAILED: ${error.message}`);
      } finally { await st.rollback(); }
    }
  } finally {
    await Promise.all([core.end(), go.end(), st.end()]);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
