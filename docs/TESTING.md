# Testing the Coswaifus Archive API

The backend has an end-to-end test suite that starts the real server
(`server/index.mjs`) against throwaway storage and drives it over HTTP. It
covers the JSON API, multipart uploads and image variants, media serving and
path-traversal hardening, backup/restore round trips, ZIP-slip rejection,
admin password/session/CSRF/rate-limit protection, persistence across restarts,
and the SPA fallback.

## Running

```bash
npm test                      # build (tsc + vite) then run every suite below
node --test scripts/test-api.mjs          # API tests only (assumes dist/ exists)
node --test scripts/test-audit-fixes.mjs  # security headers, trust proxy, OG, restore recovery
node --test scripts/test-object-store.mjs # object-store driver unit tests (mock S3)
node --test scripts/test-r2-mode.mjs      # end-to-end R2-mode tests (mock S3 + mock CDN)
node --test scripts/test-backup-offsite.mjs # offsite backup uploads to the mock S3 server (temp port + storage)
node --test scripts/test-supabase-mode.mjs # Supabase/PostgREST driver against a mock PostgREST server
```

`test-audit-fixes.mjs` covers the hardening audit fixes: baseline security
headers and the CSP (including that `script-src` has no `unsafe-inline`), the
sandboxed `/media` CSP, `UMBRA_PUBLIC_URL` precedence over hostile `Host` /
`X-Forwarded-Host` headers, `no-store` on `robots.txt` and `sitemap.xml`, the
placeholder origin fallback, `Secure` cookies and HSTS only from a trusted
`X-Forwarded-Proto` hop (`UMBRA_TRUST_PROXY`, `UMBRA_HSTS`), login throttling
that never locks out the correct password and is per client IP, shared OG
fallback cards for unknown slugs plus the per-IP OG limiter, and rollback of an
interrupted restore on the next boot.

`test-r2-mode.mjs` spawns the real server in `UMBRA_STORAGE_DRIVER=r2` mode against an in-process
mock S3 endpoint and a mock public origin; it uses the same isolation (ephemeral port, temp
storage dir) and never touches real credentials, the real `storage/` directory or a running
server. It covers bucket writes and public URLs, `/api/config`, `/media` redirects, OG cards,
restart persistence, 503 + rollback on bucket failure, backup/restore round trips, `storage/r2.json`
credentials and fail-closed startup on incomplete credentials.

Node 22 is required (`node:test`, built-in `fetch`/`FormData`, `zlib.crc32`).
No extra dependencies are needed: fixtures are generated with `sharp`, and
archives are read with `adm-zip`, both already in `package.json`.

## How it is isolated

- Each top-level test spawns its own server on a free ephemeral port, with
  `UMBRA_STORAGE_DIR` pointing at a fresh directory under `os.tmpdir()`.
- Automatic backups are disabled in tests (`UMBRA_BACKUP_ENABLED=0`), except
  where the scheduler is exercised explicitly.
- The real `storage/` directory and any server already running on
  `PORT=5173` are never touched. Servers are stopped with `SIGTERM` and temp
  directories removed when the tests finish, including on failure.

## What is covered

| Area | Tests |
| --- | --- |
| Health, catalog, SPA fallback, unknown routes | `/api/health`, empty catalog shape, `index.html` fallback for client routes, immutable asset caching, JSON 404 for unknown API routes, 503 page routes when `dist/` is missing |
| Works | create with defaults, field validation (`invalid_field`, `invalid_tags`, `invalid_body`, `malformed_json`, `payload_too_large`), list/get/patch/delete, catalog derivation |
| Collections | slug generation and fallback, `slug_taken`, validation, patch, delete detaches member works |
| Uploads and variants | PNG/JPEG/WebP/GIF (animated), `sm`/`md`/`lg` dimensions and byte sizes, no upscaling, sanitised original names, unsupported/mismatched/empty/malformed multipart, 40-file cap, unknown work |
| Media | cache and security headers, `HEAD`, 404 for missing files, traversal and encoded traversal attempts |
| Photo lifecycle | cover selection/clearing, reorder validation, delete removes original and variants from disk, last photo clears cover, deleting a work removes its files |
| Size limits | oversized uploads (`file_too_large`) and backups (`backup_too_large`) leave no leftovers |
| Backup and restore | `GET /api/backup` archive layout, delete-then-restore round trip, variant regeneration, rejection of malformed archives, zip-slip/absolute/backslash entries, missing/duplicate files — storage stays unchanged on every rejection |
| Admin auth | Always required on all mutating and backup/restore endpoints: cookie session + CSRF or `Bearer`/`x-admin-token`; missing/wrong/expired/tampered cookies return `401 "Admin authentication required"`; reads and media stay public |
| Admin passwords and secrets | `UMBRA_ADMIN_PASSWORD` precedence over `UMBRA_ADMIN_TOKEN`; generated `admin-password.txt` and `.session-secret` are mode `0600`; password never empty; rotation invalidates old sessions; auth files survive backup/restore and restart |
| Sessions and CSRF | Login cookie flags (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` on HTTPS/`x-forwarded-proto`), 12h default vs 7d remember TTLs, session probe, logout CSRF + nonce revocation + cookie clearing, missing/wrong CSRF → `403 csrf_required`, password change invalidates sessions |
| Rate limiting | 5 failed logins per IP return `401 invalid_credentials`; the 6th returns `429 rate_limited` with `Retry-After` and `retryAfter`; the correct password still succeeds while an IP is limited and resets the counter; other IPs are unaffected; in-memory helper covers window expiry/reset |
| Security headers | `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and the CSP on app and API responses; HSTS only over HTTPS; `/media` served with a `sandbox` CSP |
| Public URL and OG | `robots.txt`/`sitemap.xml` use `UMBRA_PUBLIC_URL` (or the placeholder) and never the request `Host`; OG cards share one fallback for unknown slugs and are per-IP rate limited |
| Restore recovery | An interrupted restore (marker file plus rollback copies) is rolled back on the next boot and the marker is removed |
| Persistence | catalog, works, media and variants survive a server restart |
| Backup scheduler | disabled by env, manual `POST /api/backups`, listing and download, traversal blocked on `/api/backups/:file` |

## Continuous integration

`.github/workflows/ci.yml` runs on pushes to `main` and on pull requests:
Node 22, `npm ci`, `npm run build`, then
`node --test scripts/test-api.mjs`. `sharp` ships prebuilt Linux x64
binaries, so no system image libraries are required on `ubuntu-latest`.

## Adding a test

Append a `test("...", async (t) => { ... })` block to
`scripts/test-api.mjs`, start a server with `startServer()` (and optionally
`env: { ... }`), and stop it in a `finally`. By default `startServer()` injects
a temporary `UMBRA_ADMIN_PASSWORD`, signs in, and the `api()` helper sends the
session cookie + `x-umbra-csrf` automatically; pass `anonymous: true` for
unauthenticated probes (or `autoAuth: false` to manage login yourself).
`rawRequest()` is for paths that `fetch` would normalise (like
`/media/../catalog.json`) and accepts explicit headers; use
`assertApiError(res, status, code)` for error responses. Fixtures are generated
once and shared through `fixtures()`.
