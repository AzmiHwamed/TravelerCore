# TravelerCore

TravelerCore is the shared platform behind **GoCity** and **SmartTravel**. It owns:

| Area | What it does |
|---|---|
| **Identity** | One traveler account (`subject` UUID) for both apps: register, login, provider sign-in, token refresh with rotation, sign-out everywhere |
| **Browser SSO** | An httpOnly cookie that lets "Continue as …" and single sign-out work across both web apps |
| **Shared profile** | Name, photo, phone, language and currency, versioned so each app applies only newer changes |
| **Token wallet** | One AI-token balance per traveler: spend, refund, grant, one-time import, ledger, central AI prices and token packages |
| **Shared trips** | The common fields of a trip (title, destination, dates, travellers, cover, notes, budget), linked to each app's own trip |
| **Shared expenses** | A copy of each app's trip expenses, so the other app can show them |

Each app keeps its own database, users, trips and expenses. Core only holds what both apps share, and the apps
reach it **server to server** (except the browser SSO routes). See
`../TravalerCore-SubPlatforms/TRAVELER-CORE.md` for how the apps use it end to end.

- Runs on port **3002**, every route is under **`/api`**.
- Swagger: `http://localhost:3002/api/docs` (documents the private API; do not expose it publicly).
- In Swagger click **Authorize** and enter a full client credential such as `gocity:<secret>` for `x-traveler-client`.

## Running it

```bash
npm install
npm run start:dev      # watch mode, http://localhost:3002/api
npm run build && npm run start   # compiled
```

Core needs MySQL. It reads `.env` (and, for backwards compatibility, `../smarttravel-new/.env`).

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `PORT` | no (3002) | HTTP port |
| `TRAVELER_CORE_JWT_SECRET` | **yes** | Signs access and refresh tokens (HMAC). Long and random; never shared with the apps |
| `TRAVELER_CORE_CLIENTS` | **yes** | Comma-separated app credentials, `name:secret` each, e.g. `gocity:…,smarttravel:…`. The name (`gocity`, `smarttravel`) is how Core knows which app is calling |
| `TRAVELER_CORE_WEB_ORIGINS` | **yes** | Comma-separated web origins allowed to call `/api/sso/*` with cookies (both frontends) |
| `TRAVELER_CORE_COOKIE_SAMESITE` | no (`lax`) | `lax` when Core and the apps share a parent domain; `none` (HTTPS only) when they are on unrelated domains |
| `TRAVELER_CORE_COOKIE_DOMAIN` | no | Parent domain for the SSO cookie, e.g. `.example.com` |
| `TRAVELER_CORE_PUBLIC_URL` | no (`http://localhost:<PORT>`) | Public origin of Core, used for shared profile-image URLs |
| `TRAVELER_CORE_ACCESS_TTL` | no (`15m`) | Access-token lifetime |
| `TRAVELER_CORE_REFRESH_TTL_DAYS` | no (30) | Refresh-token / SSO cookie lifetime |
| `TRAVELER_CORE_DB_HOST` `_PORT` `_USERNAME` `_PASSWORD` `_NAME` | yes* | MySQL connection (*falls back to `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_NAME`) |
| `TYPEORM_SYNCHRONIZE` | no | `true`/`false` to force schema auto-sync. Default: on outside production, off when `NODE_ENV=production` |
| `TYPEORM_RUN_MIGRATIONS` | no | `true` runs `src/migrations` on start |
| `NODE_ENV` | no | `production` turns off schema auto-sync and makes the SSO cookie `Secure` |

Each app needs the matching `TRAVELER_CORE_CLIENT` (its own `name:secret` from `TRAVELER_CORE_CLIENTS`) and
`TRAVELER_CORE_URL` (Core's origin **without** `/api`).

## Security model

- **App credentials.** Every `/api/internal/*` call carries `x-traveler-client: <name>:<secret>`. Core checks it
  against `TRAVELER_CORE_CLIENTS` and uses the *name* as the calling app (it is never taken from the request body).
- **Linked travelers only.** Core records which app signed each traveler in (`traveler_core_account_links`, written on
  register, login, issue, refresh and validate). Profile, wallet, trip and expense calls are refused with
  `403 SUBJECT_NOT_LINKED` for a traveler the calling app has not signed in through Core.
- **Verified email.** An identity is only handed out by email alone (`issue`) when its email is verified, or when the
  calling app is already linked to it. This stops someone who registered with another person's email in one app from
  taking over that person's account in the other.
- **Refresh tokens** are stored and rotated: each refresh revokes the presented token and issues a new one in the same
  family. Re-using a token rotated more than 30 s ago revokes the whole family (theft detection).
- **Sign-out everywhere** bumps the account's `sessionVersion`, so every access and refresh token stops working.
- **Tokens are HMAC-signed** with `TRAVELER_CORE_JWT_SECRET`. The apps never verify them themselves; they ask Core
  (`/identity/validate`), which also checks revocation. Moving to RS256/JWKS therefore only changes Core.

## API

All bodies are JSON. `subject` is the traveler's Core UUID.

### Native app handoff — `/api/internal/identity/mobile-handoff`

For browser-free GoCity ⇄ SmartTravel sign-in, the authenticated source product backend creates a code with `POST create` (`{subject, targetClient}`). It opens the target app through a **verified App Link / Universal Link** with the returned `code`. The target app sends the code to its own backend, which calls `POST exchange`; only that target backend can redeem it. Codes are random, stored only as SHA-256 hashes, single-use, and expire after 60 seconds. Never put a JWT or refresh token in a link.

### Browser SSO — `/api/sso` (called by the web apps with `credentials: 'include'`, no app credential)

| Route | Purpose |
|---|---|
| `POST /sso/session` `{refreshToken}` | Store the Core session in the httpOnly cookie `traveler_core_session` after an app sign-in |
| `GET /sso/continue` | Rotate the cookie and return Core tokens; the web app hands the access token to its own backend |
| `GET /sso/available` | `{available, profile}` for the "Continue as …" card |
| `POST /sso/logout[?everywhere=true]` | Forget the session in this browser; with `everywhere=true` sign out of every app and device |

### Identity — `/api/internal/identity`

| Route | Purpose |
|---|---|
| `POST register` | Create an identity (email, password, names) → tokens |
| `POST login` | Email + password → tokens |
| `POST issue` `{email}` | Tokens for an existing identity, after the app verified the user itself (see *Verified email*) |
| `POST provider/issue` | Link a verified Firebase/Google/Facebook identity and issue a session |
| `POST refresh` `{refreshToken}` | Rotate a refresh token |
| `POST validate` `{accessToken}` | Verify an access token → profile (`id` = subject) |
| `POST profile` `{subject}` | Shared profile with `profileVersion` |
| `POST profile/update` `{subject, …fields}` | Update shared profile fields (omitted = kept, `null` = cleared); bumps `profileVersion` |
| `POST sessions/revoke` `{subject}` | Sign the traveler out everywhere (e.g. after a password reset) |
| `GET /api/profile-images/:subject` | Stable public URL of the traveler's shared photo |

Token responses: `{subject, email, accessToken, refreshToken, expiresIn}`.

### Token wallet — `/api/internal/wallet`

| Route | Purpose |
|---|---|
| `GET :subject` | `{subject, availableTokens}` |
| `GET :subject/ledger?limit=` | Latest entries (kind, delta, balanceAfter, reason, source app, time) |
| `POST :subject/spend` `{amount, reason, idempotencyKey}` | Debit; **402 `NOT_ENOUGH_TOKENS`** with `requiredTokens`/`availableTokens` when short |
| `POST :subject/refund` `{idempotencyKey, reason}` | Give back exactly what the spend with that key took, once |
| `POST :subject/grant` `{amount, reason, idempotencyKey}` | Credit (e.g. a purchase) |
| `POST :subject/import` `{amount, idempotencyKey}` | One-time move of an app's old local balance |
| `GET prices/services` (`POST prices/list`) | Central AI prices (`receiptScan` 3, `interpreterTurn` 5, `textTranslation` 1, `tripPlan` 8 by default) |
| `POST prices/:service` `{tokenCost}` | Change a price (both apps use it) |
| `GET packages/list` | Token packages for sale (managed in SmartTravel's admin) |
| `POST packages/sync` `{packages}` | Replace the packages managed by the calling app |

Rules: amounts are positive whole numbers; a spend only succeeds if the balance covers it (conditional update, no
overdraft under concurrency); `(source app, idempotencyKey)` is unique, so a retried request is applied once and
returns the original result.

### Shared trips — `/api/internal/trips`

| Route | Purpose |
|---|---|
| `POST upsert` `{subject, localId, title, …}` | Create or update the shared copy of the app's trip `localId`; only fields sent are changed; bumps `version` |
| `POST link` `{subject, tripId, localId}` | Link a shared trip to a local trip created from it ("Add to …") |
| `POST delete` `{subject, localId}` | The local trip was deleted: the owner's delete removes the shared trip (soft delete), a member only unlinks |
| `POST unlink` `{subject, localId}` | Forget the link (e.g. the shared trip was deleted elsewhere) |
| `POST list` `{subject}` | The traveler's shared trips with `version`, `updatedBy`, `deleted`, the caller's `localId` and `platforms` |

Shared fields: `title`, `destination`, `country`, `startDate`, `endDate`, `travelers`, `coverUrl`, `notes`,
`budgetTotal`, `currency`. Conflicts: last write wins (`version`, `updatedBy`).

### Shared expenses — `/api/internal/expenses`

| Route | Purpose |
|---|---|
| `POST upsert` | Create or update the shared copy of an app's expense (keyed by app + local id; trip by shared or local trip id) |
| `POST delete` | The local expense was deleted |
| `POST trip` | All shared expenses of one trip (from every app) |
| `POST list` | The traveler's shared expenses |

## Database

Tables (MySQL): `traveler_core_accounts` (with `email_verified` and the shared-profile columns),
`traveler_core_account_links`, `traveler_core_provider_links`, `traveler_core_refresh_tokens`,
`traveler_core_wallets`, `traveler_core_wallet_entries`, `traveler_core_ai_prices`, `traveler_core_token_packages`,
`traveler_core_trips`, `traveler_core_trip_members`, `traveler_core_trip_links`, `traveler_core_expenses`.

- **Development:** schema auto-sync is on (unless `TYPEORM_SYNCHRONIZE=false`).
- **Production:** set `NODE_ENV=production` (auto-sync off), then create the schema once, in this order:
  1. `migrations/20261126_shared_platform.sql` — account links, shared-profile columns, wallet, AI prices, token
     packages, shared trips (safe to re-run).
  2. `migrations/20261203_refresh_tokens_expenses_email_verified.sql` — `email_verified`, `traveler_core_refresh_tokens`,
     `traveler_core_expenses` (safe to re-run).
  3. The TypeORM migrations in `src/migrations` (provider links), with `TYPEORM_RUN_MIGRATIONS=true` on one start.

  The SQL files match the entities (types, defaults, index names), so a production database and a development
  database created by auto-sync end up identical.

One-time imports run on start: `data/identities.json` (old identity store) and `data/trips.json` (old trip store) are
imported idempotently and kept as backups.

## Maintenance scripts (`scripts/`)

Run from this folder. Each prints what it would do; add `--apply` to make changes.

| Script | Purpose |
|---|---|
| `node scripts/merge-trips.js` | Merge trips that already exist in both apps into one shared trip |
| `node scripts/dedupe-trips.js` | Remove duplicate shared trips (same traveler, name and dates) |
| `node scripts/migrate-expenses.js` | Copy existing GoCity and SmartTravel expenses into Core |
| `node scripts/diagnose-expenses.js <GoCity trip id>` | Read-only: where a trip's expenses are in each system |

## Production checklist

1. MySQL with the schema above; `NODE_ENV=production`.
2. New long random `TRAVELER_CORE_JWT_SECRET` and new client secrets in `TRAVELER_CORE_CLIENTS`; copy each app's
   `name:secret` into its `TRAVELER_CORE_CLIENT`.
3. HTTPS. Put Core and both web apps on subdomains of one domain and set `TRAVELER_CORE_COOKIE_DOMAIN`
   (keep `SameSite=lax`); unrelated domains need `TRAVELER_CORE_COOKIE_SAMESITE=none` and some browsers will still
   block the cookie.
4. `TRAVELER_CORE_WEB_ORIGINS` = the real web app origins; `TRAVELER_CORE_PUBLIC_URL` = Core's public origin.
5. Keep `/api/internal/*` and `/api/docs` off the public internet (only the app backends need them); only `/api/sso/*`
   and `/api/profile-images/*` must be reachable from browsers.
