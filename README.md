# Umbra Archive

A standalone, dark, editorial index of fictional character works. Umbra is a
Vite + React SPA backed by a small Node/Express server that stores works,
collections and uploaded photos on local disk. Every content list starts empty,
so the app renders designed empty states until the owner adds real media.

Everything here is original code and synthetic placeholders: no external images,
no hotlinks, no scraped content, and no third-party branding. The brand name
"Umbra Archive" is invented for this build.

## Stack

- Vite 7 + React 19 + TypeScript
- `react-router-dom` for client-side routing
- Plain CSS design system (dark neo-brutalist theme, responsive, no UI framework)
- Self-hosted **Manrope** variable font (`src/assets/fonts/`)
- Express 5 + Multer 2 backend (`server/`) with file-based storage (`UMBRA_STORAGE_DIR`)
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
`UMBRA_API_PORT` if the backend runs on another port. Run Vite on another port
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

| Variable             | Default     | Purpose                                                              |
| -------------------- | ----------- | -------------------------------------------------------------------- |
| `PORT`               | `5173`      | HTTP port for `npm start` / `npm run server`. `dev:server` sets 8787. |
| `UMBRA_STORAGE_DIR`  | `./storage` | Catalog and media directory. Relative paths resolve from the repo root. |
| `UMBRA_ADMIN_TOKEN`  | unset       | When set, mutating `/api` calls require this token. Unset = local-first, writes open. |
| `UMBRA_MAX_FILE_MB`  | `25`        | Per-file upload limit in MB.                                         |
| `UMBRA_DIST_DIR`     | `./dist`    | Directory containing the built SPA.                                  |
| `UMBRA_API_PORT`     | `8787`      | Vite dev proxy target port (read by `vite.config.ts` only).          |

Secrets are never hardcoded; set `UMBRA_ADMIN_TOKEN` in the process environment.
Example:

```bash
UMBRA_ADMIN_TOKEN="$(openssl rand -hex 24)" npm start
```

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

## Storage layout

Everything under `UMBRA_STORAGE_DIR` is gitignored except the tracked
placeholder `storage/.gitkeep`:

```
storage/
├── .gitkeep                  # tracked; keeps the folder in git
├── catalog.json              # created on first run: { version, updatedAt, works, collections }
└── media/
    └── <uuid>.<ext>          # uploaded originals: jpg | png | webp | gif | avif
```

- If `catalog.json` is missing it is initialized to an empty catalog (no sample
  content). `media/` is created on boot.
- On boot, stale temp files (`.upload-*.tmp`, `catalog.json.*.tmp`) and media
  files not referenced by any work are pruned; referenced media is never touched.
- Writes are **atomic** (temp file in the same directory + `rename`) and
  serialized through a single promise-queue mutex, so concurrent requests cannot
  corrupt the catalog.
- `catalog.json` stores only `{ version, updatedAt, works, collections }`.
  `creators`, `popularTags`, `trending`, `recentlyUpdated` and collection
  counts are derived per request (see
  [Derived catalog fields](#derived-catalog-fields)).
- Uploaded files are stored as `<uuid>.<ext>` under `media/`. Client filenames
  are never used on disk (the sanitized basename is kept only as
  `originalName` metadata).
- **No thumbnails**: originals are served as-is with
  `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options:
  nosniff` and the extension's content type.
- **Accepted images**: JPEG, PNG, WebP, GIF, AVIF (raster only; SVG, HTML and
  all other types are rejected). Each file is sniffed by magic bytes; when a
  specific image MIME type is declared it must match the sniffed type, while a
  missing/generic `application/octet-stream` type is accepted only if the bytes
  are a supported raster image. Max 25 MB per file (`UMBRA_MAX_FILE_MB`), max
  40 files per request. Width/height are recorded for JPEG, PNG, GIF and WebP
  when parseable.

## Environment / local-first auth

- If `UMBRA_ADMIN_TOKEN` is **unset**, all API calls are allowed (local-first,
  meant for a private machine).
- If it is **set**, every `POST`, `PATCH` and `DELETE` under `/api` requires
  either `Authorization: Bearer <token>` or `x-admin-token: <token>`. `GET`
  requests (catalog, works, media) stay public. A missing/wrong token returns
  `401 { "error": { "code": "unauthorized", ... } }`. The comparison is
  constant-time.
- In the browser, the Studio can pass the token via `setAdminToken(token)` from
  `src/archive/archiveApi.ts` (kept in memory + `sessionStorage`, cleared on
  tab close). Never bake a token into the bundle.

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

interface Photo {
  id: string;            // 16 hex chars
  file: string;          // generated basename, e.g. "0bcb...b9.png"
  originalName?: string; // sanitized client basename, max 120 chars
  width?: number;
  height?: number;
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

| Method   | Path                                  | Body / params                                   | Success | Notes |
| -------- | ------------------------------------- | ----------------------------------------------- | ------- | ----- |
| `GET`    | `/api/health`                         | –                                               | `200 {ok:true}` | Liveness |
| `GET`    | `/api/catalog`                        | –                                               | `200 Catalog` | Full derived catalog for public pages |
| `GET`    | `/api/works`                          | –                                               | `200 Work[]` | Convenience list |
| `GET`    | `/api/works/:id`                      | –                                               | `200 Work` | `404 work_not_found` |
| `POST`   | `/api/works`                          | `{title, creator, tier, description?, tags?, collectionSlug?, views?}` | `201 Work` | `id` generated unique; `views` default 0 |
| `PATCH`  | `/api/works/:id`                      | any of `{title, creator, tier, description, tags, collectionSlug, views, coverPhotoId}` | `200 Work` | Unknown keys ignored; `coverPhotoId: null` clears cover; `collectionSlug: null` unlinks |
| `DELETE` | `/api/works/:id`                      | –                                               | `200 {ok:true,id}` | Also deletes all of the work's media files |
| `POST`   | `/api/works/:id/photos`               | multipart, field `photos` (1..40 files)         | `201 Work` | Appends photos; sets `coverPhotoId` to first photo if it was empty |
| `PATCH`  | `/api/works/:id/photos/order`         | `{photoIds: string[]}`                          | `200 Work` | Must be a permutation of all photo ids; sets `order` 0..n-1 |
| `DELETE` | `/api/works/:id/photos/:photoId`      | –                                               | `200 Work` | Deletes file; compacts `order`; cover falls back to first remaining photo or `null` |
| `GET`    | `/api/collections`                    | –                                               | `200 Collection[]` | |
| `POST`   | `/api/collections`                    | `{title, creator, slug?, tiers?, description?, tags?, coverPhotoId?}` | `201 Collection` | `slug` generated from title if omitted; `409 slug_taken` on collision |
| `PATCH`  | `/api/collections/:slug`              | any of `{title, creator, tiers, description, tags, coverPhotoId}` | `200 Collection` | Slug is immutable |
| `DELETE` | `/api/collections/:slug`              | –                                               | `200 {ok:true,slug}` | Works in it are kept and get `collectionSlug: null` |
| `GET`/`HEAD` | `/media/:file`                    | –                                               | `200` image bytes | Safe filename check; `404 media_not_found`; immutable cache header |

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
`unknown_collection`, `unknown_photo` · `401`: `unauthorized` · `404`:
`work_not_found`, `photo_not_found`, `collection_not_found`, `media_not_found`,
`not_found` · `409`: `slug_taken` · `413`: `file_too_large`,
`payload_too_large` · `415`: `unsupported_media_type` · `500`:
`internal_error`.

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
# Create a work (add -H "Authorization: Bearer $UMBRA_ADMIN_TOKEN" when the token is set)
curl -s -X POST http://localhost:5173/api/works \
  -H 'Content-Type: application/json' \
  -d '{"title":"Midnight Reverie","creator":"Nyx","tier":"lewd",
       "description":"First set","tags":["night","studio"]}'

# Upload two photos in one request (field name is always "photos")
curl -s -X POST http://localhost:5173/api/works/midnight-reverie-a1a284/photos \
  -F 'photos=@cover.png' -F 'photos=@detail.jpg'

# Read the catalog
curl -s http://localhost:5173/api/catalog

# Reorder photos
curl -s -X PATCH http://localhost:5173/api/works/midnight-reverie-a1a284/photos/order \
  -H 'Content-Type: application/json' \
  -d '{"photoIds":["<second-photo-id>","<first-photo-id>"]}'

# Set the cover
curl -s -X PATCH http://localhost:5173/api/works/midnight-reverie-a1a284 \
  -H 'Content-Type: application/json' \
  -d '{"coverPhotoId":"<photo-id>"}'

# Delete one photo, then the whole work (removes its media files)
curl -s -X DELETE http://localhost:5173/api/works/midnight-reverie-a1a284/photos/<photo-id>
curl -s -X DELETE http://localhost:5173/api/works/midnight-reverie-a1a284

# Collections
curl -s -X POST http://localhost:5173/api/collections \
  -H 'Content-Type: application/json' \
  -d '{"title":"Velvet Hours","creator":"Nyx","tiers":["lewd"],"tags":["night"]}'
curl -s -X PATCH http://localhost:5173/api/collections/velvet-hours \
  -H 'Content-Type: application/json' -d '{"description":"Night set"}'
curl -s -X DELETE http://localhost:5173/api/collections/velvet-hours
```

## Frontend data integration

- `src/archive/archiveData.ts` — `ArchiveWork` now carries `photos`,
  `coverPhotoId`, `description`, `tags`, `collectionSlug`, `updatedAt`;
  `ArchiveCollection` carries `description`, `tags`, `coverPhotoId`.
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
  `deleteCollection`, plus `mediaUrl(file)`, `coverUrl(work)`, `getAdminToken`,
  `setAdminToken`, `ArchiveApiError`, and the input types. Every mutation calls
  `notifyCatalogChanged` internally so mounted pages update. Mutating JSON
  requests and XHR uploads send `Authorization: Bearer <token>` when a token is
  stored (in memory + `sessionStorage`).
- `src/archive/ArchiveBits.tsx` exports `CoverImage`, `workCoverUrl`,
  `collectionCoverUrl` and `photoImageUrl`, so cards, directory rows, favorites
  and related works all render real `/media/...` covers with alt text and keep
  the gradient placeholder when a work has no photos.
- `src/archive/CollectionPage.tsx` resolves both works and collections from the
  catalog (including member works and their photos), renders real images in the
  stage, thumbnail strip, gallery grid and lightbox, and shows
  description/tags/views/updates from the API data. `/collection/preview` and
  unknown slugs keep their designed empty states.
- Directory pages read the derived catalog: Cosplayers shows creators with a
  cover from their first visual work and work/view counts; Characters lists
  works with thumbnails, tags and a tag filter; Popular ranks by views.
- Home search matches title, creator, tier, tags, description and collection
  slug; sort, tier filters, pagination, trending and recentlyUpdated all read
  the refreshed catalog store. `refreshCatalog()` serializes and queues
  refreshes so a mutation always lands after any in-flight fetch.
- `src/archive/ArchiveStudioPage.tsx` + `src/styles/archive-studio.css` — the
  Studio at `/studio` (works manager, photo manager with drag/drop + file input
  upload/progress/errors, set cover, button reorder, delete confirms and copy
  public link; minimal collections manager; admin token prompt on `401`).
  Mutations refresh the shared catalog store immediately; public pages (and
  favourites/session storage fallbacks) keep working without the API. The
  work/collection rail scrolls independently on desktop so long catalogs stay
  near one viewport.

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
| `/studio`                 | Studio desk: works, photos/covers/order, collections, admin token  |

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

## Local demo state

Favorites and the demo session (no real accounts) live in `localStorage`:

- `umbra:archive:favorites` — saved work/collection ids
- `umbra:archive:session` — the demo user `{ email, name }`
- `umbra:archive:catalog` — optional offline catalog override (test/fixture
  fallback; ignored whenever `/api/catalog` is reachable)
- `umbra:archive:catalog:rev` — internal revision tick used to sync tabs
- `umbra:archive:adminToken` — `sessionStorage` only; admin token for the
  current tab, set from the Studio via `setAdminToken()`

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
│   ├── index.mjs                 # Express app: API, auth, uploads, /media, SPA fallback
│   └── storage.mjs               # catalog persistence, mutex, atomic writes, image sniffing
├── storage/
│   └── .gitkeep                  # runtime catalog.json + media/ are gitignored
├── public/
│   └── favicon.svg               # Umbra eclipse mark
├── src/
│   ├── archive/
│   │   ├── ArchiveLayout.tsx    # shell: header, drawer, footer, toasts
│   │   ├── ArchiveHomePage.tsx  # home: hero, filters, grid, charts
│   │   ├── CollectionPage.tsx   # collection viewer + lightbox
│   │   ├── FavoritesPage.tsx / LoginPage.tsx
│   │   ├── ArchiveDirectoryPages.tsx  # cosplayers / characters / popular
│   │   ├── ArchiveInfoPage.tsx  # info / tos / contact
│   │   ├── ArchiveStudioPage.tsx  # Studio: works, photos, collections, token
│   │   ├── ArchiveBits.tsx / ArchiveIcons.tsx / ArchiveToasts.tsx
│   │   ├── archiveData.ts       # types, empty seeds + storage keys
│   │   ├── archiveStore.ts      # favorites/session/catalog store (API + fallback)
│   │   └── archiveApi.ts        # typed API client for the Studio
│   ├── styles/
│   │   ├── archive.css          # scoped .umbra design system
│   │   ├── archive-detail.css   # detail/secondary pages
│   │   ├── archive-studio.css   # Studio desk (us- prefix)
│   │   └── globals.css          # minimal reset + base
│   ├── assets/fonts/            # Manrope (self-hosted)
│   ├── App.tsx                  # root routes + legacy /archive redirect
│   └── main.tsx
├── index.html                   # title/meta: Umbra Archive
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

- Single-process, single-node storage: no backups, no external object store,
  no multi-instance sharing. Back up `UMBRA_STORAGE_DIR` to keep photos.
- No thumbnails, image re-encoding, EXIF stripping or virus scanning; originals
  are served byte-for-byte from `/media`. AVIF dimensions are not parsed.
- Admin auth is a single shared token, not user accounts. Without
  `UMBRA_ADMIN_TOKEN`, anyone who can reach the server can write. The Studio
  stores the token only in `sessionStorage` for the current tab and shows a
  token prompt on `401`.
- Favorites and the demo session are per-browser `localStorage`, not synced.
- Studio reorder uses accessible up/down buttons (no drag reordering yet).
  Admin auth is still one shared token, not per-user accounts.
- The SPA fallback in production is served by `npm start`; `npm run preview`
  is static-only and has no API.
