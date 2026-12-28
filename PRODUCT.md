# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Adults (18+) who browse an archive of fictional character works, and the
archive owner who publishes works, uploads photos and restores backups from the
Studio at `/studio`.

## Product Purpose

Coswaifus Archive is a dark, editorial gallery for character works: a collection
grid with tier filters, search, sorting and pagination, plus creator,
character, tag, popular and collection pages. Content comes from a small
Express backend with a local catalog, image variants and backups.

## Positioning

An archive treated like a printed art index: plate numbers, hairline rules,
quiet typography, and deliberate empty states instead of a generic media grid.

## Operating Context

One Node process (`server/index.mjs`) serves the built Vite + React SPA from
`dist/`, the JSON API under `/api`, uploaded media under `/media`, and dynamic
SEO endpoints (`/robots.txt`, `/sitemap.xml`, `/og/*`). The catalog and media
live in `COSWAIFUS_STORAGE_DIR` (default `./storage`); originals and variants can
instead be kept in R2/S3 object storage. Favorites, the local demo session and
the age-gate acknowledgement live in the browser's `localStorage`; admin
publishing uses an `HttpOnly` session cookie plus a CSRF token.

## Capabilities and Constraints

- Routes: `/` (home), `/collection/:slug` (work id or collection slug),
  `/cosplayers`, `/characters`, `/popular`, `/cosplayers/:slug`,
  `/characters/:slug`, `/tags/:slug`, `/favorites`, `/login`, `/info`, `/tos`,
  `/contact`, `/studio`, and an in-app 404 for unknown paths. Legacy `/archive`
  and `/archive/*` links redirect to the matching root route.
- Real media: uploads are stored byte-for-byte as originals and re-encoded into
  responsive WebP variants (`sm`/`md`/`lg` = 480/960/1600 px, never upscaled).
- Studio: create/edit/delete works and collections, upload/reorder/delete
  photos, set covers, download and restore ZIP backups. Protected by a shared
  admin password, CSRF-checked cookie sessions and per-IP login throttling.
- Automatic scheduled backups and a manual backup download endpoint.
- No third-party text, branding, trackers or external media hotlinks.
- Local demo state only for browsing: `coswaifus:archive:favorites`,
  `coswaifus:archive:session`, `coswaifus:archive:age-ok`, and an optional
  `coswaifus:archive:catalog` override for tests/fixtures (never written by the app).
- Security headers (CSP, frame denial, COOP, Permissions-Policy, HSTS over
  HTTPS) are sent by the server; `/media/*` is served under a locked-down CSP
  with `sandbox`.

## Brand Commitments

Placeholder brand name "Coswaifus Archive" (the UI wordmark reads COSWAIFUS, the standalone name is Coswaifus), invented for this shell. Voice is quiet, editorial, and neutral. The 18+ notice appears in the footer and on collection metadata.

## Evidence on Hand

Real catalog content uploaded through the Studio, with generated covers and
responsive variants. No real user accounts or testimonials.

## Product Principles

1. Empty is a designed state, not a missing one.
2. Structure before inventory: the shell should read well with zero works.
3. Editorial restraint over dashboard density.
4. Accessibility and focus states are part of the look, not a later pass.

## Accessibility & Inclusion

Keyboard-first navigation, a skip link, visible focus rings, semantic
landmarks, one `h1` per page, a focus-trapped mobile drawer and dialogs,
`aria-expanded`/`aria-haspopup`/`aria-controls` on menus, labeled controls, and
contrast checked with the Impeccable detector at desktop and mobile widths.
