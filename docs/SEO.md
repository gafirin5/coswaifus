# SEO, sharing and PWA assets

Coswaifus Archive has a **dynamic SEO layer** (live sitemap, robots, generated Open
Graph cards and a per-route document head) on top of the static assets from the
first iteration. This document covers both: what ships, how the dynamic parts
work, and how to configure them. It complements `docs/BACKUP.md` (storage) and
`DESIGN.md` (visual system).

## Dynamic SEO (current behaviour)

### Server endpoints — `server/seo.mjs`

Mounted in `server/index.mjs` **before** the `/media` handler, `express.static`
and the SPA history fallback, so these paths always win over the static files in
`public/` (and `dist/`). `/api`, `/media`, `/studio`, `/api/backups` and the
admin-token guard are untouched.

| Endpoint | Response |
| --- | --- |
| `GET /sitemap.xml` | `application/xml; charset=utf-8`. Built from the **live** catalog on every request (no static list): `/`, `/cosplayers`, `/characters`, `/popular`, `/info`, `/tos`, `/contact`, every `/collection/:workId`, every `/collection/:collectionSlug`, every derived `/cosplayers/:slug`, `/characters/:slug`, `/tags/:slug`. |
| `GET /robots.txt` | `text/plain`. Allows `/`, disallows `/studio`, `/studio/`, `/favorites`, `/login`, `/api/`, `/media/`, and prints `Sitemap: <base>/sitemap.xml`. |
| `GET /og/collection/:slug.png` | 1200×630 PNG card. `:slug` is a work id **or** a collection slug. |
| `GET /og/creator/:slug.png` | 1200×630 PNG card for a cosplayer/creator. |
| `GET /og/character/:slug.png` | 1200×630 PNG card for a character. |
| `GET /og/tag/:slug.png` | 1200×630 PNG card for a tag. |

Sitemap details:

- Taxonomy derivations **mirror** `src/archive/archiveTaxonomy.ts` (`slugify`,
  `normalizeTag`, `tagSlug`, `decodeTaxonomySlug`, `deriveCharacterName`,
  `characterSlugFor`, the creator/character/tag grouping and the
  `character: <name>` tag fallback) so URLs match the SPA routes. Creators come
  from `works.creator`/`catalog.creators`; characters from `work.character` →
  collection title (`work.collectionSlug`) → `character: ...` tag; tags from
  `work.tags`, `collection.tags` and `popularTags`.
- Each `<loc>` is `base + path` with path segments passed through
  `encodeURIComponent` (so `日本語` becomes `%E6%97%A5%E6%9C%AC%E8%AA%9E` and is
  never double-encoded) and then XML-escaped (`&`, `<`, `>`, `"`, `'`).
- `<lastmod>` is an ISO timestamp from `updatedAt`/`addedAt` when available.
- Excluded on purpose: `/studio`, `/favorites`, `/login`, legacy `/archive`,
  `/collection/preview`, and any work/collection whose slug is `preview`.
- `Cache-Control: public, max-age=300`.
- On a storage error the route still returns a valid static-only sitemap.

Open Graph card details:

- Coswaifus neo-brutalist style: `#1a1b1e` ground, `#fe90e8` accent, white 2px
  border with an offset accent plate, `COSWAIFUS ARCHIVE` wordmark, eyebrow label,
  wrapped title, creator / tier / meta lines, footer line and a small `18+` note.
- If the work/collection/creator/character/tag has a cover photo
  (`lg` → `md` → `sm` → original, resolved through `storage.resolveMedia`, so
  only files inside `COSWAIFUS_STORAGE_DIR/media` are ever read) it is
  cover-cropped to 1200×630 and composited under a dark gradient veil for
  legibility. Otherwise a branded typographic card is rendered.
- **Unknown slug**: returns **200** with a branded fallback card whose title is
  the title-cased slug and a generic "Not indexed yet" meta line. This keeps
  social scrapers happy and avoids leaking which slugs exist; nothing is logged.
- **Invalid slug / traversal**: slugs containing `/`, `\`, `..`, `.` or control
  characters are rejected with `400 application/json`; unknown kinds with `404`.
- Headers: `Content-Type: image/png`, `Cache-Control: public, max-age=3600`,
  `ETag` (SHA-1 of the PNG) with `If-None-Match` → `304`.
- Rendering: `sharp` (existing dependency) rasterises an SVG overlay and, when
  present, composites the cover. If `sharp` or the cover fails, it falls back to
  a solid dark plate, so the endpoint never crashes; a storage error yields a
  plain typographic card.
- Caching: an in-process **LRU of 64 PNG buffers** keyed by
  `kind:slug:hash(card data)`, so edits to a title/cover invalidate the entry
  and memory stays bounded. No disk cache.

### `COSWAIFUS_PUBLIC_URL` (legacy fallback `UMBRA_PUBLIC_URL`, then `PUBLIC_URL`)

Base URL is a deployment setting and is **never** derived from request headers
(`Host` / `X-Forwarded-Host` are attacker-controlled and would let anyone poison
crawler-facing absolute URLs):

1. `COSWAIFUS_PUBLIC_URL` (or legacy `UMBRA_PUBLIC_URL` / `PUBLIC_URL`) when it is a valid
   `http(s)://host[:port]` origin (trailing slashes are stripped) — set this in
   production, e.g. `COSWAIFUS_PUBLIC_URL=https://coswaifus.example.com`.
2. Otherwise the placeholder tunnel origin
   (`https://5173-agrfd4r2h3vu7sblwthpo6miky.instabox.tech`).

Both `/sitemap.xml` and `/robots.txt` use the same base. Neither endpoint is
publicly cacheable (`Cache-Control: no-store`), so a shared proxy never serves
one deployment's absolute URLs to another.

### OG cards

- `GET /og/:kind/:slug.png` renders a 1200×630 PNG, `Cache-Control:
  public, max-age=3600`, `ETag` + `304`.
- Unknown slugs share **one** cached branded fallback card ("Not in the archive
  yet"), so random paths cannot fill the LRU or burn CPU.
- Per-IP rate limit: `COSWAIFUS_OG_RATE_MAX` requests per
  `COSWAIFUS_OG_RATE_WINDOW_SECONDS` (default 60 per 60 s) → `429` with
  `Retry-After`. Client IP follows `trust proxy` (see `COSWAIFUS_TRUST_PROXY`).
  Legacy `UMBRA_OG_RATE_*` and `UMBRA_TRUST_PROXY` env names remain accepted as
  fallbacks.

### Client head manager — `src/archive/ArchiveSeo.tsx`

`<ArchiveSeo />` is rendered in `src/App.tsx` inside the Router (and before
`<AgeGate>`, so it works with the age gate on every route). It uses
`useLocation()` + `useCatalog()` from `archiveStore` and has a fallback
`fetch("/api/catalog")` when the store has no data yet, so it re-runs when the
catalog changes asynchronously and never leaves a stale title/description across
navigation.

Per route it manages, reusing exactly **one** managed tag per name/property
(duplicates are removed):

- `<title>` — `"Title · Coswaifus Archive"`, home is
  `"Coswaifus Archive — character work index"`. Covers `/` & `/archive`,
  `/collection/:slug` (work id or collection slug; `preview` → noindex
  placeholder), `/cosplayers`, `/characters`, `/popular`, `/cosplayers/:slug`,
  `/characters/:slug`, `/tags/:slug`, `/favorites`, `/login`, `/info`, `/tos`,
  `/contact`, `/studio`, and unknown routes (`Page not found`).
- `meta[name=description]`, `meta[name=robots]` (`index, follow` for public
  pages; `noindex, nofollow` for `/studio`, `/favorites`, `/login`,
  `/collection/preview` and unknown routes).
- `link[rel=canonical]` — current origin + clean pathname (no query string, no
  trailing-slash duplicate; `/archive*` collapses to the equivalent root path).
- Open Graph: `og:title`, `og:description`, `og:type`, `og:url`, `og:image`,
  `og:image:type/width/height/alt`, `og:site_name`.
- Twitter: `twitter:card` (`summary_large_image`), `twitter:title`,
  `twitter:description`, `twitter:image`, `twitter:image:alt`.
- `og:image` is an absolute URL to `/og/collection/:slug.png` (or
  `/og/creator|character|tag/:slug.png`) when that entity exists in the catalog,
  else `/og-cover.png`.
- JSON-LD: one managed `<script id="coswaifus-seo-jsonld" data-seo-jsonld>` —
  `WebSite` on the home page, minimal `ImageGallery` on collection / taxonomy
  detail pages (using only real data: name, description, url, real photo URLs,
  author), `CollectionPage`/`WebPage` on directory/info pages, and **none** on
  noindex pages. Stale JSON-LD blocks (including legacy `umbra-seo-jsonld`) are removed on every change; no fake
  ratings or reviews.
- Descriptions are neutral and derived from work description → creator → tier →
  character → collection title → tags, with neutral fallbacks; they never copy
  other sites. HTML `<` in JSON-LD is escaped.
- The old `document.title` effect in `ArchiveLayout.tsx` was removed so there is
  a single writer for the title.

### `character` field on works

Works now accept an optional `character` string (≤120 chars) in
`POST /api/works` and `PATCH /api/works/:id` (empty string / `null` clears it),
projected by `publicWork`, included in the catalog and in backups/restores
(`server/backup.mjs`). It is validated and omitted when empty, so existing
catalogs and tests are unaffected.

### Verification done for the dynamic layer

- `npm run build` passes.
- Temp server on port `5203` with `COSWAIFUS_STORAGE_DIR=/tmp/coswaifus-seodyn-test`:
  seeded a collection + two works (one with `character`, tiny PNG upload):
  - `/sitemap.xml` valid XML, static + work + collection + cosplayer +
    character + tag URLs, percent-encoded non-ASCII, XML-escaped `&`/`<`,
    `lastmod` present, excludes `/studio`, `/login`, `/favorites`, `/archive`,
    `/collection/preview`.
  - `/robots.txt` has the absolute `Sitemap:` line; `COSWAIFUS_PUBLIC_URL` (or
    `PUBLIC_URL`) overrides the base. Request `Host`/`X-Forwarded-Host` headers
    are ignored, and both endpoints send `Cache-Control: no-store`.
  - All four OG endpoints return valid 1200×630 PNG (43–74 KB), `image/png`,
    `Cache-Control: public, max-age=3600`, `ETag`, `304` on `If-None-Match`;
    unknown slug → 200 branded fallback; traversal/`..`/`.` → 400; unknown kind
    → 404.
  - Empty catalog: sitemap (7 static URLs) valid XML, all OG endpoints 200.
  - Playwright (Chromium, age gate bypassed via
    `localStorage["coswaifus:archive:age-ok"]`): all 18 routes checked for title,
    description, canonical, og:title, absolute og:image, robots (noindex on
    studio/favorites/login/preview/unknown), one tag per name, JSON-LD
    present/absent as expected, one `h1`, no overflow, 0 console errors;
    client-side navigation swaps title/description/JSON-LD; legacy `/archive`
    resolves to home. Unknown routes render the in-app `ArchiveNotFoundPage`
    (single `h1`, breadcrumb, link back to the index) under `Page not found` +
    `noindex, nofollow`.
  - `node --test scripts/test-api.mjs`: 56/56 pass.

### Caveats

- Social scrapers do not execute JS: they see `index.html`'s static tags and
  `og-cover.png`. The per-route tags are written by the client; server-side
  prerender would be the next step for per-route link previews.
- Fonts in generated PNGs are system fonts (`DejaVu Sans`, with Arial/Liberation
  fallbacks); Manrope is not embedded in the dynamic cards (the static
  `og-cover.png` keeps its embedded Manrope).
- The in-process LRU is per server process; restarts regenerate cards on first
  hit.

## Static assets (first iteration)

| File | Purpose |
| --- | --- |
| `index.html` | Title, description, `robots`, Open Graph, Twitter `summary_large_image`, canonical-ish `og:url`, theme colour, icon / apple-touch-icon / manifest links. |
| `public/site.webmanifest` | Installable PWA manifest: name `Coswaifus Archive`, short name `Coswaifus`, standalone, `#1a1b1e` background/theme, 192 + 512 icons as both `any` and `maskable`. |
| `public/icons/icon-192.png` | 192×192 PNG app icon (favicon mark, dark plate, pink eclipse, white chrome border). |
| `public/icons/icon-512.png` | 512×512 PNG app icon. |
| `public/og-cover.png` | 1200×630 social card: wordmark, tagline, 18+ note. Under 1 MB. |
| `public/og-cover.svg` | Editable source for the social card (fonts embedded, so it renders identically anywhere). |
| `public/robots.txt` | Allows all crawlers, disallows `/studio`, `/api/`, `/media/`, points at the sitemap. |
| `public/sitemap.xml` | Static public routes only (see list below), with `lastmod`, `changefreq`, `priority`. |

Routes listed in `sitemap.xml`:

`/`, `/favorites`, `/login`, `/cosplayers`, `/characters`, `/popular`, `/info`, `/tos`, `/contact`

Not listed: `/studio` (private workspace), `/collection/:slug` (dynamic), legacy
`/archive/*` redirects.

### Design notes

- Icons reuse the `public/favicon.svg` motif: `#1a1b1e` ground, `#fe90e8` accent,
  2px white chrome border (scaled up for the 512 viewBox), plus the three tier dots
  (sage `#99e885`, gold `#f7cb46`, plum `#b48aa8`) from `DESIGN.md`.
- The icon is full-bleed and its artwork stays inside the central 80 % safe zone,
  so the same file works for `purpose: "any"` and `purpose: "maskable"`.
- The OG card uses Manrope (the site typeface, embedded in `og-cover.svg` and
  rasterised once with `sharp`), the same hard offset shadow and pink primary
  stamp as the UI, and a small `18+` badge so shared links carry the age notice.
- PNGs are generated once and committed; no build step is required. If you change
  `og-cover.svg` or the icon source, re-render with `sharp` (the project already
  depends on it) and keep the dimensions above.

## Changing the domain / base URL

The current deployment is a sandbox tunnel, so the absolute base is a **placeholder**:

```
https://5173-agrfd4r2h3vu7sblwthpo6miky.instabox.tech
```

It is hard-coded in exactly these places (static files cannot read env vars):

1. `index.html` — `og:url`, `og:image`, `twitter:image` (and the comment above them).
2. `public/robots.txt` — the `Sitemap:` line.
3. `public/sitemap.xml` — every `<loc>`.

When deploying to your own origin (for example `https://coswaifus.example.com`), run a
search-and-replace of the placeholder across those three files, rebuild
(`npm run build`) and redeploy. Keep the new base identical in all three; do not
add a trailing slash to the replacement because the existing URLs already carry
one (`<base>/` and `<base>/og-cover.png`). Then:

- Submit `https://<your-domain>/sitemap.xml` in Google Search Console / Bing
  Webmaster Tools.
- Re-scrape the home page with the Facebook Sharing Debugger, LinkedIn Post
  Inspector, and X Card Validator so they drop cached OG data.
- If the site is ever served under a sub-path, also set Vite `base` and rewrite
  the asset links in `index.html` and `site.webmanifest` (icons/manifest use
  root-relative `/...` paths).

Optional: if you want the base injected at runtime instead, add a small
placeholder token (for example `__SITE_URL__`) in `index.html` and replace it from
`server/index.mjs` when serving the SPA fallback. That was not done here because
it touches `server/index.mjs`, which is outside this change.

## Static layer notes (superseded by the dynamic layer above)

- **Per-route meta / title / description.** `index.html` carries the home-page
  metadata; other routes get the generic title and description. A SPA needs either
  client-side updates of `<title>`/meta (already partly done in
  `ArchiveLayout.tsx` for the title) or server-side prerender/SSR for per-route
  titles, canonicals, and OG tags.
- **Dynamic per-collection meta/OG.** `/collection/:slug` pages all share the
  home OG card. Per-collection titles, descriptions and cover images would need
  server-side rendering or an edge/prerender step, plus generated OG images.
- **Server-generated sitemap.** `sitemap.xml` is a static file in `public/`, so it
  cannot list collections that exist only in `COSWAIFUS_STORAGE_DIR`. When the
  catalog stabilises, add a `GET /sitemap.xml` route in `server/index.mjs` that
  reads the store and emits `<loc>` for each public collection (and optionally
  creators), and remove/ignore the static file.
- **Canonical `<link rel="canonical">`.** Skipped on purpose: with one static
  HTML file, a hard-coded canonical would wrongly point every route at `/`.
  Add it once routes are prerendered or the SPA sets it per location.
- **`robots.txt` crawl-delay, hreflang, structured data (JSON-LD), RSS.**
  Not needed for a single-language placeholder index.
- **An 18+ interstitial gate.** The age gate is client-side and does not block
  crawlers; do not rely on it for age verification. Search engines will see the
  same public pages; keep adult-only copy out of metadata (it currently is:
  metadata is neutral, with a short "18+" note on the OG card and description).

## Further recommendations

1. **Set the real domain before launch** and update the three files above.
2. **Prerender** at least `/`, `/cosplayers`, `/characters`, `/popular`, and
   `/collection/:slug` (for example with a small Express route that injects
   route-specific `<title>`/description/OG tags into `dist/index.html`, or a
   prerender plugin). That unlocks per-page sharing cards and canonical URLs.
3. **Generate per-collection OG images** from the cover photo + title using
   `sharp` when a collection is created (1200×630, same palette as
   `og-cover.svg`).
4. **Keep metadata neutral.** Titles/descriptions avoid explicit wording so
   previews are not filtered by social platforms; the 18+ badge on the card and
   a short notice are enough.
5. **Watch asset weight.** `og-cover.png` is ~63 KB; keep it under 1 MB and
   regenerate from the SVG if you change branding. Social platforms cache the
   image aggressively — bump the filename (for example `og-cover-v2.png`) if you
   need to force a refresh.
6. **Cache headers.** The Express static handler marks long-hashed files as
   immutable; the new non-hashed assets (`/icons/*.png`, `/og-cover.png`,
   `/site.webmanifest`, `/robots.txt`, `/sitemap.xml`) get default headers. If
   icons change, consider versioning their filenames or adding a short
   `Cache-Control` for `site.webmanifest`.

## Verification

Run from the repo root (use a temp port and temp storage so the live server is
untouched):

```sh
npm run build
PORT=5199 COSWAIFUS_STORAGE_DIR=/tmp/coswaifus-seo-test npm start
curl -sI http://127.0.0.1:5199/robots.txt
curl -sI http://127.0.0.1:5199/sitemap.xml
curl -sI http://127.0.0.1:5199/site.webmanifest
curl -sI http://127.0.0.1:5199/icons/icon-192.png
curl -sI http://127.0.0.1:5199/icons/icon-512.png
curl -sI http://127.0.0.1:5199/og-cover.png
```

Expect `200`, content types `text/plain`, `application/xml`, `application/manifest+json`
(or `application/json`), `image/png`, and non-zero sizes. `dist/` should contain
`robots.txt`, `sitemap.xml`, `site.webmanifest`, `og-cover.png`, `icons/*.png`,
and an `index.html` carrying the meta/OG/manifest tags.
