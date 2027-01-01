# Coswaifus Archive

A standalone, dark, editorial index of fictional character works. Coswaifus is a
Vite + React SPA backed by a small Node/Express server that stores works,
collections and uploaded photos on local disk. Every content list starts empty,
so the app renders designed empty states until the owner adds real media.

Everything here is original code and synthetic placeholders: no external images,
no hotlinks, no scraped content, and no third-party branding. The brand name
"Coswaifus Archive" is invented for this build.

### Branding and legacy aliases

The product is **Coswaifus Archive**. Canonical technical identifiers use the
`coswaifus` name, while legacy `umbra` identifiers stay accepted as fallbacks
so existing deployments, browsers, cookies, localStorage data, backups and
tests keep working with no data loss:

- **Environment:** canonical `COSWAIFUS_*` variables (`COSWAIFUS_STORAGE_DIR`,
  `COSWAIFUS_ADMIN_PASSWORD`, `COSWAIFUS_BACKUP_*`, `COSWAIFUS_R2_*`, ...).
  Legacy `UMBRA_*` names are used when the canonical name is unset; if both are
  set, `COSWAIFUS_*` wins. Existing generic `R2_*`/`S3_*`/`SUPABASE_*` and
  `PUBLIC_URL` names remain accepted after the `UMBRA_*` fallback.
- **localStorage:** canonical keys `coswaifus:archive:*` (`catalog`, `favorites`,
  `session`, `age-ok`, `catalog:rev`) and canonical custom events. Reads fall
  back to legacy `umbra:archive:*` values and copy them to the canonical key;
  writes target the canonical key and clear the legacy key.
- **Auth:** canonical `coswaifus_admin` cookie and `x-coswaifus-csrf` header.
  The server still accepts the legacy `umbra_admin` cookie (migrating it to the
  canonical cookie on authenticated requests), clears both on logout, and
  accepts `x-umbra-csrf` as a fallback CSRF header.
- **Styles/components:** canonical `.coswaifus` root class with selectors that
  also match legacy `.umbra`; `.u-*`, `us-`/`ut-` prefixes and `--u-*` tokens
  are kept. `CoswaifusMark` is the canonical component export, with `UmbraMark`
  kept as a legacy alias.
- **Backups:** new snapshots are named `coswaifus-backup-*.zip` and logs use
  `[coswaifus-backup]`. Legacy `umbra-backup-*.zip` files are still listed,
  downloaded, restorable, pruned and accepted by offsite retention.
- **SEO:** JSON-LD uses `<script id="coswaifus-seo-jsonld">`; stale legacy
  `umbra-seo-jsonld` blocks are removed.

Infrastructure identifiers intentionally kept for compatibility:

- The existing R2 bucket `umbra-media-test` and key prefix `umbra` (configurable
  through `R2_PREFIX` / `COSWAIFUS_R2_PREFIX`).
- Supabase schema/table/view names in project `coswives` (ref
  `znqnfoemlowgrmwaomyi`).
- The repository folder name `umbra-archive` (and local path
  `/data/workspace/umbra-archive`).
- Existing `Archive*.tsx` component/file names and routes; URLs are unchanged.

## Stack

- Vite 7 + React 19 + TypeScript
- `react-router-dom` for client-side routing
- Plain CSS design system (dark neo-brutalist theme, responsive, no UI framework)
- Self-hosted **Manrope** variable font (`src/assets/fonts/`)
- Express 5 + Multer 2 backend (`server/`) with file-based storage (`COSWAIFUS_STORAGE_DIR`)
- `sharp` image pipeline (responsive WebP variants) + `archiver` / `adm-zip` for ZIP backup & restore
- Favorites and demo session stay in `localStorage`; the catalog comes from the API

## Quick start

```bash
npm install
```

### Development (two terminals)

```bash
npm run dev:server   # API + media on http://localhost:8787 (alias: npm run server)
npm run dev          # Vite on http://localhost:5173, proxies /api and /media to 8787
```

Vite proxies `/api` and `/media` to `http://127.0.0.1:8787`; set
`COSWAIFUS_API_PORT` if the backend runs on another port. Run Vite on another port
when 5173 is taken:

```bash
npm run dev -- --host 0.0.0.0 --port 5180
```

### Production (one process, one port)

```bash
npm run build        # tsc --noEmit && vite build -> dist/
npm start            # serves dist/ + /api + /media on PORT (default 5173)
```

`npm start` requires `dist/` to exist to serve the SPA. Without a build it
still serves the API and returns a plain 503 with a hint for page routes.

### Environment variables

Canonical variables use the `COSWAIFUS_*` prefix; legacy `UMBRA_*` names still
work as fallbacks whenever the canonical variable is unset, and `COSWAIFUS_*`
wins if both are set.

| Variable             | Default     | Purpose                                                              |
| -------------------- | ----------- | -------------------------------------------------------------------- |
| `PORT`               | `5173`      | HTTP port for `npm start` / `npm run server`. `dev:server` sets 8787. |
| `COSWAIFUS_STORAGE_DIR`  | `./storage` | Catalog and media directory. Relative paths resolve from the repo root. |
| `COSWAIFUS_ADMIN_PASSWORD`| unset      | Admin password for Studio sign-in and API auth. When unset, a non-empty `COSWAIFUS_ADMIN_TOKEN` is used for compatibility; if both are unset, a strong password is generated once at `<storage>/admin-password.txt` (mode `0600`). |
| `COSWAIFUS_ADMIN_TOKEN`  | unset       | Legacy fallback accepted as the admin password when `COSWAIFUS_ADMIN_PASSWORD` is unset. Bearer / `x-admin-token` clients can send the active password (or legacy token). |
| `COSWAIFUS_MAX_FILE_MB`  | `25`        | Per-file upload limit in MB.                                         |
| `COSWAIFUS_MAX_BACKUP_MB`| `500`       | Max restore archive upload size in MB (also caps multipart body).    |
| `COSWAIFUS_BACKUP_OFFSITE` | unset | Opt-in: any value other than `0`/`false`/`no`/`off` enables uploading each snapshot ZIP to the offsite store (default OFF). |
| `COSWAIFUS_BACKUP_OFFSITE_PREFIX` | `backups/` | Object-store key prefix prepended to snapshot filenames. |
| `COSWAIFUS_BACKUP_OFFSITE_KEEP` | same as `COSWAIFUS_BACKUP_KEEP` (`7`) | Number of most recent matching remote snapshots kept, independent from local retention. |
| `COSWAIFUS_BACKUP_OFFSITE_DRIVER` | unset | Optional r2/s3 namespace selector for the offsite destination; existing `R2_*`/`S3_*` may be reused automatically. |
| `COSWAIFUS_BACKUP_R2_CONFIG` | unset | Optional offsite JSON credentials file, gitignored as `<storage>/backup-r2.json`. |
| `COSWAIFUS_DIST_DIR`     | `./dist`    | Directory containing the built SPA.                                  |
| `COSWAIFUS_API_PORT`     | `8787`      | Vite dev proxy target port (read by `vite.config.ts` only).          |
| `COSWAIFUS_PUBLIC_URL`   | placeholder | Absolute public origin used for robots/sitemap/OG links. `Host`/`X-Forwarded-Host` headers are ignored. `PUBLIC_URL` is accepted as a legacy fallback. |
| `COSWAIFUS_TRUST_PROXY`  | `1`         | Express `trust proxy` setting (hop count, `loopback`/`uniquelocal`/subnet list, or `false`). Controls `req.ip` (login + OG rate limits) and `req.secure` (`Secure` cookies, HSTS). |
| `COSWAIFUS_HSTS`         | `1`         | Send `Strict-Transport-Security` on HTTPS requests. `0` disables. |
| `COSWAIFUS_MEDIA_ORIGINS`| unset      | Extra origins allowed in `img-src` (space/comma list), e.g. a CDN host. R2/S3 public URL + endpoint are added automatically when object storage is on. |
| `COSWAIFUS_OG_RATE_MAX`  | `60`        | Per-IP `/og/*` card requests per window. `COSWAIFUS_OG_RATE_WINDOW_SECONDS` (default `60`) sets the window. |
| `COSWAIFUS_STORAGE_DRIVER` | unset     | `local` (default), `r2` or `s3`. When `r2`/`s3`, photo originals and `sm`/`md`/`lg` variants live in the object bucket and are served from `R2_PUBLIC_URL` / `S3_PUBLIC_URL`. Config comes from `R2_*`/`S3_*` env vars or `<storage>/r2.json` (`COSWAIFUS_R2_CONFIG` overrides the path); env wins. See `docs/R2.md`. |
| `COSWAIFUS_DATA_DRIVER` | unset     | `local` (default) or `supabase`. When `supabase`, the catalog metadata is served from a PostgREST endpoint via `COSWAIFUS_SUPABASE_URL` + `COSWAIFUS_SUPABASE_SERVICE_ROLE_KEY` (legacy `UMBRA_SUPABASE_*`/`SUPABASE_*`, or `<storage>/supabase.json`) and the schema is in project `coswives` (ref `znqnfoemlowgrmwaomyi`). See `docs/SUPABASE.md`. |
| `TURNSTILE_SITE_KEY`     | unset       | Cloudflare Turnstile **site key** shown on the download-link gateway page. Also accepted as `COSWAIFUS_TURNSTILE_SITE_KEY`. |
| `TURNSTILE_SECRET_KEY`   | unset       | Cloudflare Turnstile **secret key** used by `POST /api/verify-captcha` (`siteverify`). When unset the gateway runs in clearly-marked **dev mode** (no captcha; the page shows a dev-mode note) so the flow can be tested locally. Also accepted as `COSWAIFUS_TURNSTILE_SECRET_KEY`. |
| `TURNSTILE_VERIFY_URL`   | Cloudflare  | Override the Turnstile `siteverify` URL (tests only). |
| `GATEWAY_BASE_URL`       | request origin | Public origin used for gateway links shown in Studio (e.g. `https://gw.example.com`) when the gateway runs on a separate domain. Also accepted as `COSWAIFUS_GATEWAY_BASE_URL`. |
| `GATEWAY_SESSION_SECRET` | random      | HMAC secret for signed verification cookies. Set it in production so cookies survive restarts. |

Admin auth is always required. Secrets are never hardcoded; set
`COSWAIFUS_ADMIN_PASSWORD` for production:

```bash
COSWAIFUS_ADMIN_PASSWORD="$(openssl rand -base64 24)" npm start
```

If no password/token env is set, the server generates one on first boot, writes
it to `<COSWAIFUS_STORAGE_DIR>/admin-password.txt` (`0600`) and logs only that path.
The file is preserved across restarts, backups and restores.

### Scripts

| Script               | What it does                                                         |
| -------------------- | -------------------------------------------------------------------- |
| `npm run dev`        | Vite dev server on 5173 with `/api` + `/media` proxy to 8787.        |
| `npm run dev:server` | Backend on `PORT=8787` with storage `./storage` (use beside `dev`).   |
| `npm run server`     | Alias of `dev:server`.                                               |
| `npm start`          | Production server: API + media + built `dist/` on `PORT` (default 5173). |
| `npm run build`      | Type-check (`tsc --noEmit`) then build to `dist/`.                    |
| `npm run typecheck`  | Type-check only.                                                     |
| `npm run preview`    | Static `vite preview` of `dist/` on 4173 (no API; catalog falls back to local/empty). |

## 18+ age gate

The first visit to any public route shows a blocking full-screen age gate before
the archive is reachable. Confirming writes
`localStorage["coswaifus:archive:age-ok"]` = `{"ok":true,"at":"<ISO date>"}` (legacy
`umbra:archive:age-ok` is read and migrated automatically); later
visits and reloads skip the gate. Declining (or Escape) clears the key and sends
the visitor to `https://www.google.com`. The gate is mounted once in `App.tsx`
and re-evaluates on route changes, so a confirmation in another tab propagates
through the browser `storage` event.

- **Scope:** all public routes — `/`, `/collection/:slug`, `/favorites`, `/login`,
  `/cosplayers`, `/characters`, `/popular`, `/info`, `/tos`, `/contact`, and the
  legacy `/archive*` redirect (which resolves before the gate is evaluated).
- **`/studio` is exempt** so the owner can manage content without the public
  gate. It shows the usual 18+ footer notice; no second gate is rendered.
- Focus is trapped inside the dialog (`Tab`/`Shift+Tab`), initial focus lands on
  the confirm button, Escape declines, and body scroll is locked while it is
  open. Content behind it is set `inert`/`aria-hidden` and the gate restores
  focus to the previously focused element on accept.
- `src/archive/AgeGate.tsx` + `src/styles/archive-agegate.css` (scoped `.ag-*`).
  The "Reset age confirmation" link in the gate clears the key so testing can
  start from a blocked state.

```
localStorage["coswaifus:archive:age-ok"] = {"ok":true,"at":"2026-12-27T15:30:29.536Z"}
```

## Storage layout

Everything under `COSWAIFUS_STORAGE_DIR` is gitignored except the tracked
placeholder `storage/.gitkeep`:

```
storage/
├── .gitkeep                  # tracked; keeps the folder in git
├── catalog.json              # created on first run: { version, updatedAt, works, collections }
├── media/
│   ├── <uuid>.<ext>          # uploaded originals: jpg | png | webp | gif | avif (kept byte-for-byte)
│   ├── <uuid>-sm.webp        # ~480w WebP variant (only when original is wider)
│   ├── <uuid>-md.webp        # ~960w WebP variant
│   └── <uuid>-lg.webp        # ~1600w WebP variant
├── .restore-uploads/         # transient multer temp uploads for restore (pruned on boot)
└── .restore-staging-<uuid>/  # transient restore staging dir (removed after each request)
```

- If `catalog.json` is missing it is initialized to an empty catalog (no sample
  content). `media/` is created on boot.
- On boot, stale temp files (`.upload-*.tmp`, `catalog.json.*.tmp`,
  `.restore-uploads/upload-*.zip`, `.restore-staging-*`) and media files not
  referenced by any work (originals or variants) are pruned; referenced media is
  never touched.
- Writes are **atomic** (temp file in the same directory + `rename`) and
  serialized through a single promise-queue mutex, so concurrent requests cannot
  corrupt the catalog.
- `catalog.json` stores `{ version, updatedAt, works, collections }` plus the
  per-photo metadata described in [Data shapes](#data-shapes) (including
  `variants`). API responses enrich each photo and variant with
  `url: "/media/<file>"`.
  `creators`, `popularTags`, `trending`, `recentlyUpdated` and collection
  counts are derived per request (see
  [Derived catalog fields](#derived-catalog-fields)).
- Uploaded files are stored as `<uuid>.<ext>` under `media/`. Client filenames
  are never used on disk (the sanitized basename is kept only as
  `originalName` metadata).
- **Responsive variants**: every original is kept byte-for-byte as
  `<uuid>.<ext>`, and `sharp` generates WebP variants at upload time:
  `sm` ~480w, `md` ~960w, `lg` ~1600w (quality 80), preserving aspect ratio,
  auto-rotating EXIF orientation, stripping metadata, never enlarging. A tier
  is skipped when the oriented source width is not greater than the target, so
  a 700px original gets `sm` only and a 480px-or-smaller original gets no
  variants (`variants: {}`). Processing is best-effort: if sharp fails or a
  tier fails, the original is still stored and served and whatever variants
  succeeded are recorded. Animated GIF variants are a static first-frame WebP;
  the original GIF keeps the animation.
- **Serving media**: originals and variants are both served from `/media/:file`
  with `Cache-Control: public, max-age=31536000, immutable`,
  `X-Content-Type-Options: nosniff` and the file's content type. Filenames are
  strictly validated (`<uuid>.<jpg|jpeg|png|webp|gif|avif>` or
  `<uuid>-<sm|md|lg>.webp`); `/media` never accepts arbitrary paths.
- **Lazy backfill**: on boot (non-blocking), and before backup/restore,
  photos missing `variants` metadata (older catalogs) or missing declared
  variant files are reprocessed from the stored original. Failures are counted
  and logged, never fatal; an empty catalog is a no-op.
- **Accepted images**: JPEG, PNG, WebP, GIF, AVIF (raster only; SVG, HTML and
  all other types are rejected). Each file is sniffed by magic bytes; when a
  specific image MIME type is declared it must match the sniffed type, while a
  missing/generic `application/octet-stream` type is accepted only if the bytes
  are a supported raster image. Max 25 MB per file (`COSWAIFUS_MAX_FILE_MB`), max
  40 files per request. Sharp records oriented `width`/`height` (falling back
  to magic-byte dimensions) and original `bytes`; optional `dominantColor` is a
  best-effort `#rrggbb` average.

## Admin authentication and sessions

- Admin auth is **required by default** for every `POST`, `PATCH` and `DELETE`
  under `/api`, plus `GET /api/backup`, `GET/POST /api/backups*` and
  `POST /api/restore`. Public catalog/work/collection reads, `/api/health`,
  `/api/admin/session`, `/api/admin/login` and `/media` stay public.
- Password precedence: non-empty `COSWAIFUS_ADMIN_PASSWORD`, then non-empty
  `COSWAIFUS_ADMIN_TOKEN` (legacy compatibility), then
  `<COSWAIFUS_STORAGE_DIR>/admin-password.txt`. If the file is missing or empty, a
  24-character random password is generated and written with mode `0600`.
- `POST /api/admin/login` with `{ "password": "...", "remember": false }` sets
  the `coswaifus_admin` cookie: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` on
  HTTPS (including `x-forwarded-proto: https`), `Max-Age` 12 hours by default
  or 7 days with `remember: true`. Sessions are HMAC-SHA256 signed, include a
  per-session nonce and a password fingerprint, and use a persistent secret at
  `<COSWAIFUS_STORAGE_DIR>/.session-secret` (`0600`), so sessions survive restarts
  but not password rotation or logout.
- Every unsafe cookie-authenticated request must send the synchronizer token
  from `GET /api/admin/session` (or the login response) in the
  `x-coswaifus-csrf` header. Missing/wrong tokens return
  `403 { "error": { "code": "csrf_required", ... } }`. Bearer /
  `x-admin-token` API clients are exempt from CSRF; send the active password
  (or legacy token) in `Authorization: Bearer <secret>`.
- Login failures are limited to 5 per IP per 15 minutes in memory. Attempts 1–5
  return `401 invalid_credentials`; later attempts return
  `429 rate_limited` with `Retry-After` and `retryAfter` seconds. A successful
  login resets the counter.
- Missing/invalid/expired admin credentials return
  `401 { "error": { "code": "unauthorized", "message": "Admin authentication required", ... } }`.
- In the browser, `/studio` checks the session, shows a password sign-in gate
  when signed out, keeps CSRF only in memory (never in web storage), and signs
  out via `POST /api/admin/logout`. The password is never stored in the browser
  or baked into the bundle.

## API contract

Base path `/api`. Request/response bodies are JSON except photo upload, which is
`multipart/form-data`. Mutating work/collection/photo endpoints return the
updated object directly (not wrapped). All errors share one shape:

```json
{ "error": { "code": "invalid_field", "message": "title must be 1-160 characters" } }
```

All `/api` responses carry `Cache-Control: no-store` so catalog reads and
mutations are never stale; `/media` files use the immutable cache header
described above.

### Data shapes

```ts
type Tier = "innocent" | "lewd" | "sinful";

interface PhotoVariant {
  file: string;          // "<uuid>-sm.webp" | "<uuid>-md.webp" | "<uuid>-lg.webp"
  width: number;         // variant intrinsic width (no enlargement)
  height: number;
  bytes?: number;        // variant file size
  url?: string;          // "/media/<variant file>" (added by API responses only)
}

interface Photo {
  id: string;            // 16 hex chars
  file: string;          // generated original basename, e.g. "0bcb...b9.png"
  originalName?: string; // sanitized client basename, max 120 chars
  width?: number;        // oriented intrinsic dimensions (sharp, fallback sniff)
  height?: number;
  bytes?: number;        // original file size in bytes
  variants?: {           // stored in catalog.json without per-variant `url`
    sm?: PhotoVariant;
    md?: PhotoVariant;
    lg?: PhotoVariant;
  };
  dominantColor?: string; // optional "#rrggbb" average color
  addedAt: number;       // epoch ms
  order: number;         // 0-based position within the work
  url: string;           // "/media/<file>" (added by API responses)
}

interface Work {
  id: string;            // "<slug-of-title>-<6 hex>" e.g. "midnight-reverie-a1a284"
  title: string;
  creator: string;
  tier: Tier;
  description: string;   // "" when empty
  tags: string[];        // lowercase, de-duplicated, no leading '#'
  collectionSlug: string | null;
  views: number;
  addedAt: number;
  updatedAt: number;
  photos: Photo[];       // sorted by order
  coverPhotoId: string | null;
  cover?: string;        // "/media/<cover file>" when cover resolves
}

interface Collection {
  slug: string;
  title: string;
  creator: string;
  tiers: Tier[];
  description: string;
  tags: string[];
  coverPhotoId: string | null;
  works: number;         // derived: works whose collectionSlug === slug
  views: number;         // derived: summed views of those works
  addedAt: number;
  updatedAt: number;
}

interface Catalog {
  works: Work[];
  collections: Collection[];
  creators: { slug: string; name: string; works: number; views: number }[];
  trending: Work[];
  recentlyUpdated: Work[];
  popularTags: string[];
}
```

### Endpoints

Every `POST`/`PATCH`/`DELETE` below requires admin auth (session cookie + CSRF
for browsers, or `Authorization: Bearer` / `x-admin-token` for API clients).
`GET /api/backup`, `GET/POST /api/backups*` and `POST /api/restore` require
admin auth too; other reads and `/media` stay public.

| Method   | Path                                  | Body / params                                   | Success | Notes |
| -------- | ------------------------------------- | ----------------------------------------------- | ------- | ----- |
| `GET`    | `/api/health`                         | –                                               | `200 {ok:true}` | Liveness |
| `POST`   | `/api/admin/login`                    | `{password, remember?}`                         | `200 {authenticated:true, csrfToken, expiresAt, remember, method:"cookie"}` | Sets the signed `coswaifus_admin` cookie; 401 on bad password; 429 rate limit after 5 failures per IP per 15 min |
| `GET`    | `/api/admin/session`                  | –                                               | `200 {authenticated:false}` or `{authenticated:true, csrfToken, expiresAt, remember, method}` | Cookie or Bearer/token session probe; also returns the CSRF token for cookie mutations |
| `POST`   | `/api/admin/logout`                   | –                                               | `200 {ok:true}` | Requires CSRF when a valid cookie session is present; revokes the session nonce and clears the cookie (invalid cookies still clear) |
| `GET`    | `/api/catalog`                        | –                                               | `200 Catalog` | Full derived catalog for public pages |
| `GET`    | `/api/works`                          | –                                               | `200 Work[]` | Convenience list |
| `GET`    | `/api/works/:id`                      | –                                               | `200 Work` | `404 work_not_found` |
| `POST`   | `/api/works`                          | `{title, creator, tier, description?, tags?, collectionSlug?, views?}` | `201 Work` | `id` generated unique; `views` default 0 |
| `PATCH`  | `/api/works/:id`                      | any of `{title, creator, tier, description, tags, collectionSlug, views, coverPhotoId}` | `200 Work` | Unknown keys ignored; `coverPhotoId: null` clears cover; `collectionSlug: null` unlinks |
| `DELETE` | `/api/works/:id`                      | –                                               | `200 {ok:true,id}` | Also deletes all of the work's originals and variants |
| `POST`   | `/api/works/:id/photos`               | multipart, field `photos` (1..40 files)         | `201 Work` | Appends photos, stores originals, generates WebP variants, sets `coverPhotoId` to first photo if it was empty |
| `PATCH`  | `/api/works/:id/photos/order`         | `{photoIds: string[]}`                          | `200 Work` | Must be a permutation of all photo ids; sets `order` 0..n-1 |
| `DELETE` | `/api/works/:id/photos/:photoId`      | –                                               | `200 Work` | Deletes original + all variants; compacts `order`; cover falls back to first remaining photo or `null` |
| `GET`    | `/api/collections`                    | –                                               | `200 Collection[]` | |
| `POST`   | `/api/collections`                    | `{title, creator, slug?, tiers?, description?, tags?, coverPhotoId?}` | `201 Collection` | `slug` generated from title if omitted; `409 slug_taken` on collision |
| `PATCH`  | `/api/collections/:slug`              | any of `{title, creator, tiers, description, tags, coverPhotoId}` | `200 Collection` | Slug is immutable |
| `DELETE` | `/api/collections/:slug`              | –                                               | `200 {ok:true,slug}` | Works in it are kept and get `collectionSlug: null` |
| `GET`/`HEAD` | `/media/:file`                    | –                                               | `200` image bytes | Originals + variants; safe filename check; `404 media_not_found`; immutable cache header |
| `GET`    | `/api/backup`                         | – (admin auth required) | `200 application/zip` | Streams ZIP of `catalog.json` + referenced `media/` originals/variants; `Content-Disposition: attachment; filename="coswaifus-backup-<UTC timestamp>.zip"` |
| `POST`   | `/api/restore`                        | multipart, field `backup` (one `.zip`, max `COSWAIFUS_MAX_BACKUP_MB`; admin auth required) | `200 RestoreSummary` | Validates ZIP + catalog, stages under storage, swaps catalog/media with rollback, regenerates missing variants |

`setCover` is simply `PATCH /api/works/:id` with `{ "coverPhotoId": "<photoId>" }`.

### Validation rules

- `title` 1–160 chars, `creator` 1–100 chars (trimmed), `tier` ∈
  `innocent | lewd | sinful`.
- `description` string ≤ 5000 chars (`null` becomes `""`).
- `tags`: array of ≤ 40 strings; trimmed, lowercased, leading `#` stripped,
  de-duplicated, each ≤ 40 chars.
- `views`: integer 0..1,000,000,000.
- `collectionSlug`: must reference an existing collection or be `null`/empty.
- `collection.slug`: `^[a-z0-9][a-z0-9-]{0,79}$`; `photoIds` must be unique and
  cover every photo of the work.
- JSON body limit 1 MB (`413 payload_too_large`); malformed JSON → `400
  malformed_json`; malformed multipart → `400 invalid_multipart`.

### Error codes

`400`: `invalid_field`, `invalid_body`, `invalid_tags`, `invalid_image`,
`no_files`, `invalid_multipart`, `invalid_photo_order`, `malformed_json`,
`unknown_collection`, `unknown_photo`, `invalid_backup`, `no_backup` · `401`:
`unauthorized`, `invalid_credentials` · `403`: `csrf_required` · `404`:
`work_not_found`, `photo_not_found`, `collection_not_found`, `media_not_found`,
`not_found` · `409`: `slug_taken` · `413`: `file_too_large`,
`payload_too_large`, `backup_too_large` · `415`: `unsupported_media_type` ·
`429`: `rate_limited` · `500`: `internal_error`, `restore_failed`.

### Derived catalog fields

`GET /api/catalog` computes these on every read; they are not stored:

- `cover` on a work and `url` on each photo are resolved from stored filenames.
- `creators` — grouped from works by creator name (case-insensitive): slug from
  the name, work count, summed views; sorted by work count desc, then name.
- `popularTags` — up to 20 tags counted across all work tags and collection
  tags; sorted by count desc, then alphabetically.
- `trending` — top 10 works by `views` desc, tie-break `addedAt` desc.
- `recentlyUpdated` — top 12 works by `updatedAt` (fallback `addedAt`) desc.
- `collections[].works` / `views` — count and summed views of works with that
  `collectionSlug`.

### Examples

```bash
# API clients authenticate with the active admin password (or legacy token).
# The Studio uses the signed cookie + x-coswaifus-csrf header instead.
AUTH="Authorization: Bearer $COSWAIFUS_ADMIN_PASSWORD"

# Create a work
curl -s -X POST http://localhost:5173/api/works \
  -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"title":"Midnight Reverie","creator":"Nyx","tier":"lewd",
       "description":"First set","tags":["night","studio"]}'

# Upload two photos in one request (field name is always "photos")
curl -s -X POST http://localhost:5173/api/works/midnight-reverie-a1a284/photos \
  -H "$AUTH" -F 'photos=@cover.png' -F 'photos=@detail.jpg'

# Read the catalog
curl -s http://localhost:5173/api/catalog

# Reorder photos
curl -s -X PATCH http://localhost:5173/api/works/midnight-reverie-a1a284/photos/order \
  -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"photoIds":["<second-photo-id>","<first-photo-id>"]}'

# Set the cover
curl -s -X PATCH http://localhost:5173/api/works/midnight-reverie-a1a284 \
  -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"coverPhotoId":"<photo-id>"}'

# Delete one photo, then the whole work (removes its media files)
curl -s -X DELETE -H "$AUTH" http://localhost:5173/api/works/midnight-reverie-a1a284/photos/<photo-id>
curl -s -X DELETE -H "$AUTH" http://localhost:5173/api/works/midnight-reverie-a1a284

# Collections
curl -s -X POST http://localhost:5173/api/collections \
  -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"title":"Velvet Hours","creator":"Nyx","tiers":["lewd"],"tags":["night"]}'
curl -s -X PATCH http://localhost:5173/api/collections/velvet-hours \
  -H "$AUTH" -H 'Content-Type: application/json' -d '{"description":"Night set"}'
curl -s -X DELETE -H "$AUTH" http://localhost:5173/api/collections/velvet-hours
```

## Backup and restore

Photos live on the sandbox disk, so the owner can download and restore a full
ZIP archive through the API (and the Studio backup controls built on these
client methods).

### Backup — `GET /api/backup`

- Streams `Content-Type: application/zip` with
  `Content-Disposition: attachment; filename="coswaifus-backup-<timestamp>.zip"`
  (timestamp is UTC compact ISO, e.g. `20261227T155929Z`).
- Contains only `catalog.json` at the archive root and referenced
  `media/<original>` + `media/<uuid>-{sm|md|lg}.webp` entries. Temp/partial
  files, staging dirs, unreferenced/orphan media and deleted photos are never
  included. Missing disk files are skipped with a server warning.
- Before streaming, missing variants for older photos are generated best-effort
  so the archive is complete.
- **Auth**: requires admin auth (unlike public catalog reads). API clients send
  `Authorization: Bearer <password-or-legacy-token>` or `x-admin-token`; the
  Studio uses its session cookie. Unauthenticated requests return `401
  unauthorized`. In the browser `downloadBackup()` sends credentials and the
  CSRF header.

### Restore — `POST /api/restore`

- Multipart field `backup` with exactly one `.zip` file. Default upload limit
  is 500 MB (`COSWAIFUS_MAX_BACKUP_MB`); oversize uploads return `413
  backup_too_large`.
- Validation before touching live storage:
  - ZIP magic bytes and readable central directory; at most 20,000 entries and
    1 GB declared/extracted uncompressed data (`413 backup_too_large`).
  - Only `catalog.json` and `media/<valid original>` /
    `media/<uuid>-{sm|md|lg}.webp` entries are allowed. Absolute paths,
    backslashes, `..` segments (zip-slip / path traversal), nested files,
    unexpected names and duplicate entries are rejected with `400
    invalid_backup`.
  - `catalog.json` must be valid JSON with `works` and `collections` arrays and
    valid work/photo/collection shapes (ids, tiers, tags, valid original media
    filenames, variant names matching their original, unique ids/slugs).
  - Every original `photo.file` referenced by the catalog must exist in the
    archive (`400 invalid_backup` otherwise). Declared variant files missing
    from the archive are dropped from metadata and regenerated from the
    original after restore; unreferenced media entries are ignored.
- Extraction goes to a fresh `storage/.restore-staging-<uuid>/` directory. The
  validated catalog + `media/` replace the live ones inside the storage queue:
  old `media/` and `catalog.json` are moved aside, new ones are installed, the
  catalog is reloaded, and any failure rolls the previous files back
  (`restore_failed`). Old copies and staging/upload temp files are removed
  afterwards.
- Missing variants are regenerated for restored photos (`ensureVariants`).
- **Auth**: requires admin auth (checked before reading the multipart body):
  Bearer / `x-admin-token` for API clients or session cookie + `x-coswaifus-csrf`
  for the Studio. The restore swap preserves auth files such as
  `admin-password.txt` and `.session-secret`.

Response (`RestoreSummary`):

```json
{
  "ok": true,
  "works": 1,
  "collections": 1,
  "photos": 5,
  "media": 5,
  "variants": 7,
  "generatedVariants": 0,
  "backupBytes": 777727,
  "restoredAt": 1798387169312
}
```

`media` = original files restored, `variants` = variant files restored from the
archive, `generatedVariants` = variants (re)generated after restore.

```bash
# Download a backup (API clients: add -H "Authorization: Bearer $COSWAIFUS_ADMIN_PASSWORD")
curl -f -OJ http://localhost:5173/api/backup

# Restore a backup (this replaces the catalog and media after validation)
curl -f -X POST -H "Authorization: Bearer $COSWAIFUS_ADMIN_PASSWORD" \
  http://localhost:5173/api/restore \
  -F 'backup=@coswaifus-backup-20261227T155929Z.zip'
```

There is no automatic rolling local snapshot: call `GET /api/backup` (or use
the Studio Download backup button) before a restore. The restore swap keeps
rollback copies only for the duration of the swap.

## Frontend data integration

- `src/archive/archiveData.ts` — `ArchiveWork` now carries `photos`,
  `coverPhotoId`, `description`, `tags`, `collectionSlug`, `updatedAt`;
  `ArchiveCollection` carries `description`, `tags`, `coverPhotoId`;
  `ArchivePhoto` carries `bytes`, `dominantColor`, and `variants` typed as
  `Partial<Record<PhotoVariantTier, ArchivePhotoVariant>>` (`PhotoVariantTier`
  = `"sm" | "md" | "lg"`).
- `src/archive/archiveStore.ts` — `useCatalog()` / `getCatalog()` load the
  `localStorage` override or empty seed first, then fetch `GET /api/catalog`
  and swap the server catalog into the store when reachable (5 s timeout). If
  the API is down or returns an error, the local override/seed stays in place.
  Mutations made through `archiveApi.ts` dispatch a same-tab event and write a
  revision key so other tabs refresh via `storage`; `refreshCatalog()` forces a
  refresh and returns a promise.
- `src/archive/archiveApi.ts` — typed client for the Studio and public pages:
  `getCatalog`, `createWork`, `updateWork`, `deleteWork`, `uploadPhotos(workId,
  files, onProgress?, signal?)` (XHR with upload progress), `deletePhoto`,
  `reorderPhotos`, `setCover`, `createCollection`, `updateCollection`,
  `deleteCollection`, plus `mediaUrl(file)`, `photoImageUrl(photo)`,
  `photoVariantUrl(photo, tier)`, `photoSrcSet(photo)`, `photoLightboxUrl(photo)`,
  `workCoverPhoto(work)`, `collectionCoverPhoto(collection, works)`,
  `coverUrl(work)`, `getAdminSession`, `adminLogin`, `adminLogout`,
  `ADMIN_UNAUTHORIZED_EVENT`, `AdminSession`, `ArchiveApiError`, and the input
  types. Backup/restore client:
  `backupUrl()` → `/api/backup`;
  `downloadBackup({ save?, signal? })` → fetches the ZIP with the session cookie
  and CSRF header, saves `coswaifus-backup-<timestamp>.zip` by default and returns
  `{ blob, filename, bytes }`;
  `restoreBackup(file, { onProgress?, signal? })` → XHR multipart upload
  (field `backup`) to `/api/restore`, resolves with `RestoreSummary` and calls
  `notifyCatalogChanged()`. Exported types include `BackupDownload`,
  `DownloadBackupOptions`, `RestoreOptions`, `RestoreSummary` and the catalog
  types re-exported from `archiveData`. Every mutation calls
  `notifyCatalogChanged` internally so mounted pages update. Admin cookie
  sessions send `credentials: "include"`; unsafe JSON requests, XHR uploads and
  backup/restore add the in-memory `x-coswaifus-csrf` header (never persisted to
  storage). `ArchiveApiError` exposes `status`, `code`, `message` and
  `retryAfter` (seconds) for rate-limit UI.
- `src/archive/ArchiveBits.tsx` exports `CoverImage`, `workCoverUrl`,
  `workCoverPhoto`, `collectionCoverUrl`, `collectionCoverPhoto`,
  `photoImageUrl`, `photoSrcSet`, `photoVariantUrl` and `photoLightboxUrl`, so
  cards, directory rows, favorites and related works all render real
  `/media/...` covers with alt text and keep the gradient placeholder when a
  work has no photos. `CoverImage` accepts an optional `photo` record and emits
  `srcSet` with `sm`/`md`/`lg` WebP variants + the original as the largest
  candidate, a `sizes` attribute, intrinsic `width`/`height` attributes
  (CLS prevention), `decoding="async"` and `loading="lazy"` (or `eager` for
  hero/above-fold covers). When variants are absent it renders a plain
  original `<img>`.
- `src/archive/CollectionPage.tsx` resolves both works and collections from the
  catalog (including member works and their photos), renders real images in the
  stage, thumbnail strip, gallery grid and lightbox, and shows
  description/tags/views/updates from the API data. Stage, strip and grid images
  use responsive `srcSet` with the original as fallback and intrinsic
  `width`/`height`; grid/strip images are `loading="lazy" decoding="async"` with
  `object-fit: cover`. The lightbox uses the `lg` variant when present and
  falls back to the original when variants are absent (or the image is smaller
  than 1600w). `/collection/preview` and unknown slugs keep their designed
  empty states.
- Directory pages read the derived catalog: Cosplayers shows creators with a
  cover from their first visual work and work/view counts; Characters lists
  works with thumbnails, tags and a tag filter; Popular ranks by views. Creator
  cards link to `/cosplayers/:slug`, character rows show their derived character
  profile link, and the active tag filter links to `/tags/:slug`.
- **Taxonomy detail pages** (`/cosplayers/:slug`, `/characters/:slug`,
  `/tags/:slug`) live in `src/archive/ArchiveTaxonomyPage.tsx` with pure
  derivations in `src/archive/archiveTaxonomy.ts` and `ut-` styles in
  `src/styles/archive-taxonomy.css`. Each profile has a framed cover plate,
  work/view/related counts, a real-description blurb when one exists, tier tabs
  with counts, a sort select, a 12-per-page grid (same `PAGE_SIZE` as the home
  grid) and a cross-link panel section. URL params: `?tier=innocent|lewd|sinful`,
  `?sort=newest|views|title`, `?page=N` (reset to 1 on tier/sort change; the
  first page omits the param). Unknown slugs show a "not found" state; a
  completely empty catalog shows the "profiles yet" empty state instead.
  Derivations use only catalog fields, never invented bios:
  - **Cosplayers** — `work.creator` (merged case-insensitively with
    `catalog.creators` slugs) plus `catalog.collections` credited to that name.
    Blurb comes from the first of the creator's collection descriptions.
  - **Characters** — `work.character` when present, else the title of the work's
    collection (`work.collectionSlug` → `catalog.collections`), else a
    `character: <name>` tag. Works with none of these are not grouped under any
    character. Blurb comes from the first matching collection description.
  - **Tags** — `work.tags` plus `collection.tags` (a collection tag pulls in its
    member works). Tag slugs are lowercased and slugified with the same NFKD
    normalization as the server's `slugify`, so `café` → `/tags/cafe`,
    `character: tag only` → `/tags/character-tag-only`, and a tag that slugifies
    to nothing (e.g. a non-Latin script) falls back to its percent-encoded form
    (`/tags/%E7%8C%AB`). Slugs are matched after `decodeURIComponent`, so both
    forms resolve.
- Home search matches title, creator, tier, tags, description and collection
  slug; sort, tier filters, pagination, trending and recentlyUpdated all read
  the refreshed catalog store. `refreshCatalog()` serializes and queues
  refreshes so a mutation always lands after any in-flight fetch.
- `src/archive/ArchiveStudioPage.tsx` + `src/styles/archive-studio.css` — the
  Studio at `/studio` (works manager, photo manager with drag/drop + file input
  upload/progress/errors, set cover, button reorder, delete confirms and copy
  public link; minimal collections manager). `/studio` checks
  `/api/admin/session` first and shows the designed password sign-in gate when
  signed out (`StudioLogin.tsx` — split brand/form panel, show-password toggle,
  remember-for-7-days option, rate-limit/error messaging, checking state). Once
  signed in, the header shows the active session expiry and a Sign out control;
  expired/revoked sessions return to the gate with a notice. Mutations refresh
  the shared catalog store immediately; public pages (and favorites/session
  storage fallbacks) keep working without the API. The work/collection rail
  scrolls independently on desktop so long catalogs stay near one viewport.

## Routes

All pages share one `ArchiveLayout` (header, mobile drawer, footer, toast
viewport). Home lives at `/`; the rest are siblings.

| Route                     | Description                                                        |
| ------------------------- | ------------------------------------------------------------------ |
| `/`                       | Home: hero, tier filters, sort, search `?q=`, pagination, chart    |
| `/collection/:slug`       | Work or collection viewer (real photo stage, strip, lightbox)      |
| `/favorites`              | Favorites shelf, synced from the local store                       |
| `/login`                  | Demo sign-in (validated, `?next=` redirect, signed-in state)       |
| `/cosplayers`             | Creator directory from catalog (cover, works, views)               |
| `/characters`             | Alphabetical work list with tier/tag filters + search              |
| `/popular`                | Ranked chart of the most-viewed works                              |
| `/info`                   | About page (principles, local sign-up form, roadmap)               |
| `/tos`                    | Terms of use (placeholder, 18+ / fictional-content notice)        |
| `/contact`                | Contact form (local only, no backend)                              |
| `/studio`                 | Admin sign-in gate + Studio desk: works, photos, collections, Gateway / Tautan, backup/restore |
| `/:slug`                  | Download-link gateway: 15s countdown, Turnstile, "Menyiapkan tautan unduhan" (6–8 char code, never collides with app routes) |
| `/:slug/go`               | Final redirect to the hidden destination (requires the verification cookie/token) |

### Legacy `/archive` links

Old tunnel links point at `/archive` and `/archive/*`. The app keeps them
working: `/archive` redirects to `/`, and `/archive/<rest>` redirects to
`/<rest>` with search and hash preserved. In production the server also falls
back to `dist/index.html` for any non-`/api`, non-`/media` GET without a file
extension, so direct links and refreshes work; missing static assets return
404 instead of the SPA shell.

### Home query parameters

Home reads `?q=` (search), `?tier=` (innocent | lewd | sinful), `?sort=`
(newest | views | title), and `?page=` (12 per page).

## Download-link gateway (shortlinks)

The gateway hides original download URLs behind a countdown + captcha + ad page,
mirroring the blueprint in the owner's analysis document while keeping this
app's Vite + Express + storage stack (no Next.js rewrite).

### Data model

- `links`: `slug` (6–8 lowercase alnum PK, auto-generated random, never a
  reserved app route), `destination_url`, `target_label`, `click_count`,
  `is_active`, `vip_direct_url`, `created_at`.
- `settings`: `key`/`value` pairs — `global_smartlink_url` (newline-separated
  smartlink URLs), `ad_banner_160x600`, `ad_banner_160x300`,
  `ad_banner_728x90`, `ad_banner_468x60`, `ad_banner_300x250`,
  `ad_banner_320x50`, `ad_native`, `ad_social_bar`, `adblock_modal_text`.

Storage follows the existing data driver:

- **local** (default): `<COSWAIFUS_STORAGE_DIR>/gateway.json`.
- **supabase**: tables `links` and `settings` from
  `supabase/migrations/0002_gateway_links_settings.sql` (RLS enabled with no
  policies; only the service-role key reads/writes them).

### Public routes

| Route | Behaviour |
| --- | --- |
| `GET /:slug` | Server-rendered "Menyiapkan tautan unduhan" page: 15s countdown, Turnstile widget (site key from env), destination never present in HTML. After the countdown the page calls `POST /api/verify-captcha`; the verified URL is stored in `sessionStorage`, `localStorage` and the HttpOnly signed cookie `gw_verified_<slug>` (max-age 3600). The "Lanjutkan ke Tautan Unduhan" button appears when countdown is 0 and verification succeeded; clicking it opens a random smartlink (popunder, `window.open`) and navigates to `/:slug/go`. Unknown codes return 404, inactive codes 410. |
| `GET /:slug/go` | Redirects (302) to the destination only when the signed cookie (or `?token=`) matches the slug + destination; otherwise back to `/:slug`. |
| `GET /api/settings` | Public `{ smartlink_urls, urls, global_smartlink_url }` (cached in `localStorage` by the page). No destination URLs. |
| `POST /api/verify-captcha` | Body `{ slug, token }`. Validates Turnstile via `siteverify`, looks up the slug, rejects missing/invalid/inactive, increments `click_count`, sets the signed cookie and returns `{ url, smartlink_urls, urls, target_label, verify_token, click_count, dev_mode, cookie_max_age }`. With no `TURNSTILE_SECRET_KEY` it runs in dev mode and accepts an empty token. |

### Ad slots & AdBlock

The gateway page renders six Adsterra banner slots (160×600, 160×300, 728×90,
468×60, 300×250, 320×50), a native slot and a social-bar script, all configured
from Studio. **A slot with no key/URL renders nothing** — no ad keys are
invented or committed. When at least one ad slot is configured, the page runs
the AdBlock probe (`HEAD https://pagead2.googlesyndication.com/...`, 1.5s
timeout) and shows the whitelist modal at most once per 24h
(`localStorage["adblock_last_shown"]`), using the Studio-editable modal text.

### VIP bypass hook

The site has no VIP entitlement system. An extension point is wired in:
`resolveGatewayVip(req)` in `server/index.mjs` (currently accepts an admin
token + `x-coswaifus-vip: 1` for testing) and
`resolveGatewayDestination(link, { isVip })` in `shared/gateway.mjs`, which
prefers `link.vip_direct_url` when present. Wire the real VIP check there to
send VIP users straight to the destination.

### Studio admin

`/studio` → **Gateway / Tautan** tab: create/edit/delete links (auto slug or
manual 6–8 char code, destination URL, target label, active toggle, optional VIP
URL), copy the full gateway URL, view `click_count` and totals, reset clicks,
and edit smartlink URLs, ad slot keys and the AdBlock modal text. Uses the same
admin cookie + CSRF (`x-coswaifus-csrf`) auth as the rest of Studio.

Admin API (all require admin auth; mutations require CSRF for cookie sessions):

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/gateway/links` | List links |
| `POST` | `/api/gateway/links` | Create link `{ slug?, destination_url, target_label?, is_active? }` |
| `PATCH` | `/api/gateway/links/:slug` | Update link |
| `DELETE` | `/api/gateway/links/:slug` | Delete link |
| `POST` | `/api/gateway/links/:slug/reset-clicks` | Reset `click_count` to 0 |
| `GET` | `/api/gateway/settings` | Admin state: settings + captcha config + base URL |
| `PATCH` | `/api/gateway/settings` | Update smartlinks / ad slots / AdBlock text |

### Running locally

```bash
npm run build
TURNSTILE_SITE_KEY= TURNSTILE_SECRET_KEY= npm start   # dev-mode captcha, http://localhost:5173
```

Then sign in at `/studio`, open **Gateway / Tautan**, create a link, and open
`http://localhost:5173/<slug>`. To test real captcha, set both
`TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` from the Cloudflare dashboard.

### What the owner still needs to supply

- Cloudflare Turnstile keys (free) for production captcha.
- An Adsterra publisher account + smartlink URLs and banner/native/social-bar
  unit keys (or leave them empty — the page renders without ads).

## Local demo state

Favorites and the demo session (no real accounts) live in `localStorage`:

- `coswaifus:archive:favorites` — saved work/collection ids
- `coswaifus:archive:session` — the demo user `{ email, name }`
- `coswaifus:archive:catalog` — optional offline catalog override used by tests and
  fixture runs (the live catalog from `/api/catalog` always wins once it
  responds, and the override is never written by the app itself)
- `coswaifus:archive:catalog:rev` — internal revision tick used to sync tabs

Admin auth state is not in `localStorage` or `sessionStorage`: the Studio uses
an `HttpOnly` session cookie plus an in-memory CSRF token, and the password is
never stored in the browser.

Login is a validated local demo (any valid email + a 6+ character password)
with `?next=` redirect; no password is stored. Toasts render once from the
layout so actions on any route share one corner.

## Empty by design

`src/archive/archiveData.ts` seed arrays stay intentionally empty; real content
comes from the API/`catalog.json`. The seed is the fallback when the backend is
unreachable.

## Build and serve

```bash
npm run build        # tsc --noEmit && vite build
npm start            # production: dist/ + API + media on PORT (default 5173)
npm run preview      # static preview only on http://localhost:4173 (no API)
npm run typecheck    # tsc --noEmit only
```

## Project layout

```
umbra-archive/
├── server/
│   ├── index.mjs                 # Express app: API, auth, uploads, backup/restore, /media, SPA fallback
│   ├── auth.mjs                  # admin password/secret files, signed cookie sessions, CSRF, rate limit
│   ├── storage.mjs               # catalog persistence, mutex, atomic writes, image sniffing, variants, restore swap
│   ├── images.mjs                # sharp WebP variants (sm/md/lg), auto-rotate, metadata strip
│   └── backup.mjs                # ZIP validation (zip-slip safe), catalog validation, staging extract
├── storage/
│   └── .gitkeep                  # runtime catalog.json + media/ are gitignored
├── public/
│   ├── favicon.svg               # Coswaifus eclipse mark
│   └── gateway-assets/           # Gateway page CSS/JS + self-hosted fonts
├── shared/gateway.mjs            # Gateway helpers shared by server + browser bundle
├── src/
│   ├── archive/
│   │   ├── ArchiveLayout.tsx    # shell: header, drawer, footer, toasts
│   │   ├── ArchiveHomePage.tsx  # home: hero, filters, grid, charts
│   │   ├── CollectionPage.tsx   # collection viewer + lightbox
│   │   ├── FavoritesPage.tsx / LoginPage.tsx
│   │   ├── ArchiveDirectoryPages.tsx  # cosplayers / characters / popular
│   │   ├── ArchiveTaxonomyPage.tsx    # /cosplayers/:slug, /characters/:slug, /tags/:slug
│   │   ├── archiveTaxonomy.ts         # pure creator/character/tag derivations
│   │   ├── ArchiveInfoPage.tsx  # info / tos / contact
│   │   ├── ArchiveStudioPage.tsx  # Studio auth gate + works, photos, collections, Gateway
│   ├── studio/GatewayLinksPanel.tsx  # Studio Gateway / Tautan tab (links + settings)
│   │   ├── studio/StudioLogin.tsx # designed admin sign-in / checking states
│   │   ├── ArchiveBits.tsx / ArchiveIcons.tsx / ArchiveToasts.tsx
│   │   ├── archiveData.ts       # types, empty seeds + storage keys
│   │   ├── archiveStore.ts      # favorites/session/catalog store (API + fallback)
│   │   └── archiveApi.ts        # typed API client for the Studio
│   ├── styles/
│   │   ├── archive.css          # scoped .coswaifus design system
│   │   ├── archive-detail.css   # detail/secondary pages
│   │   ├── archive-taxonomy.css # taxonomy profiles (ut- prefix)
│   │   ├── archive-studio.css   # Studio desk (us- prefix)
│   │   ├── archive-studio-auth.css # Studio sign-in gate (us-auth- prefix)
│   │   └── globals.css          # minimal reset + base
│   ├── assets/fonts/            # Manrope (self-hosted)
│   ├── App.tsx                  # root routes + legacy /archive redirect
│   └── main.tsx
├── index.html                   # title/meta: Coswaifus Archive
├── vite.config.ts               # dev proxy /api + /media -> 8787
└── tsconfig.json
```

## Accessibility

Skip link, `<header>/<nav>/<main>/<footer>` landmarks, one `h1` per page, hot
pink `:focus-visible` rings, `aria-modal` mobile drawer, lightbox and Studio
dialogs that trap Tab and close on Escape, `aria-pressed` favorites, live error
announcements on forms, and body/meta contrast that clears 4.5:1 on every
surface. Studio photo reorder up/down buttons are keyboard-operable and move
focus with the reordered/deleted photo. Verified with no horizontal overflow at
1440, 768 and 390 px.

## Limitations / caveats

- Single-process catalog: one node owns the catalog file. Originals/variants
  can live in R2/S3 (`COSWAIFUS_STORAGE_DRIVER=r2|s3`, see `docs/R2.md`), and
  automatic snapshots run on a schedule (`COSWAIFUS_BACKUP_*`, see
  `docs/BACKUP.md`), but there is no multi-instance catalog sharing. Restores
  validate and swap locally with rollback; an interrupted restore is detected
  and rolled back on the next boot (`.restore-in-progress.json` marker).
- Originals are served byte-for-byte from `/media` (including original EXIF) and
  are not virus-scanned. Responsive WebP variants are re-encoded, EXIF
  auto-rotated and metadata stripped; sharp failures keep the upload working
  without breaking the original. GIF variants capture the first frame. AVIF
  dimensions depend on the bundled sharp/libvips build (magic-byte fallback
  applies).
- Favorites and the demo session are per-browser `localStorage`, not synced.
- Studio reorder supports both pointer drag-and-drop (with before/after drop
  indicator; not keyboard-operable by nature) and the accessible up/down
  buttons, which move focus with the reordered/deleted photo.
- Admin auth is a single shared password, not user accounts. The password is
  read once from `COSWAIFUS_ADMIN_PASSWORD` / `COSWAIFUS_ADMIN_TOKEN` /
  `<COSWAIFUS_STORAGE_DIR>/admin-password.txt` (generated when missing, mode
  `0600`); sessions are HMAC-signed cookies with a persistent secret, so they
  survive restarts but are revoked by logout and by password rotation.
- Sessions are per-process plus a persistent signing secret, and the login rate
  limiter is in-memory, so a multi-process/multi-instance deployment would need
  a shared secret/limiter. Backups contain the catalog and media only, never
  the password or session secret.
- The SPA fallback in production is served by `npm start`; `npm run preview`
  is static-only and has no API.
