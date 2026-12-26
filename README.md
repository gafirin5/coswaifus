# Umbra Archive

A standalone, dark, editorial index of fictional character works. Umbra is a
UI shell: collections, tiers, creator and collection pages, a quiet collection
viewer, favorites and a local demo sign-in. Every content list is intentionally
empty, so the app renders designed empty states rather than real media.

Everything here is original code and synthetic placeholders: no external images,
no hotlinks, no scraped content, and no third-party branding. The brand name
"Umbra Archive" is invented for this build.

This project was split out of the DemoTube Vite app into its own self-contained
app. It has no dependency on DemoTube, its media, admin, or watch/embed pages.

## Stack

- Vite 7 + React 19 + TypeScript
- `react-router-dom` for client-side routing
- Plain CSS design system (dark neo-brutalist theme, responsive, no UI framework)
- Self-hosted **Manrope** variable font (`src/assets/fonts/`)
- All state in `localStorage` (no backend)

## Quick start

```bash
npm install
npm run dev          # http://localhost:5173
```

Run on another port (e.g. beside another checkout):

```bash
npm run dev -- --host 0.0.0.0 --port 5180
```

## Routes

All pages share one `ArchiveLayout` (header, mobile drawer, footer, toast
viewport). Home lives at `/`; the rest are siblings.

| Route                     | Description                                                        |
| ------------------------- | ------------------------------------------------------------------ |
| `/`                       | Home: hero, tier filters, sort, search `?q=`, pagination, chart    |
| `/collection/:slug`       | Collection viewer (plate stage, prev/next, filmstrip, lightbox)    |
| `/favorites`              | Favorites shelf, synced from the local store                       |
| `/login`                  | Demo sign-in (validated, `?next=` redirect, signed-in state)       |
| `/cosplayers`             | Creator directory (empty state until creators exist)               |
| `/characters`             | Alphabetical character list with tier filter + search              |
| `/popular`                | Ranked chart of the most-viewed works                              |
| `/info`                   | About page (principles, local sign-up form, roadmap)               |
| `/tos`                    | Terms of use (placeholder, 18+ / fictional-content notice)         |
| `/contact`                | Contact form (local only, no backend)                              |

### Legacy `/archive` links

Old tunnel links point at `/archive` and `/archive/*`. The app keeps them
working: `/archive` redirects to `/`, and `/archive/<rest>` redirects to
`/<rest>` with search and hash preserved (e.g. `/archive/collection/preview`
→ `/collection/preview`). Header, footer, and in-page links all point at the
root routes.

### Home query parameters

Home reads `?q=` (search), `?tier=` (innocent | lewd | sinful), `?sort=`
(newest | views | title), and `?page=` (12 per page).

## Local demo state

The app is a UI prototype: there is no server and no account system. All state
lives in the browser's `localStorage` under these keys:

- `umbra:archive:favorites` — saved work/collection ids
- `umbra:archive:session` — the demo user `{ email, name }`
- `umbra:archive:catalog` — optional catalog override (used by tests/fixtures;
  if present and valid it replaces the empty seed arrays)

Favorites are shared across every page (cards, detail, header badge) through a
small `useSyncExternalStore` store. Login is a validated local demo (any valid
email + a 6+ character password) with `?next=` redirect; no password is stored.
Toasts render once from the layout so actions on any route share one corner.

## Empty by design

`src/archive/archiveData.ts` is the single source every page reads from. Its
seed arrays are intentionally empty, so filling them later is the only step
needed to turn the placeholder shell into a real archive.

## Build and serve

```bash
npm run build        # tsc --noEmit && vite build
npm run preview      # vite preview on http://localhost:4173
npm run typecheck    # tsc --noEmit only
```

`dist/` is a static SPA: any static host works as long as unknown paths fall
back to `index.html`.

## Project layout

```
umbra-archive/
├── public/
│   └── favicon.svg              # Umbra eclipse mark
├── src/
│   ├── archive/
│   │   ├── ArchiveLayout.tsx    # shell: header, drawer, footer, toasts
│   │   ├── ArchiveHomePage.tsx  # home: hero, filters, grid, charts
│   │   ├── CollectionPage.tsx   # collection viewer + lightbox
│   │   ├── FavoritesPage.tsx / LoginPage.tsx
│   │   ├── ArchiveDirectoryPages.tsx  # cosplayers / characters / popular
│   │   ├── ArchiveInfoPage.tsx  # info / tos / contact
│   │   ├── ArchiveBits.tsx / ArchiveIcons.tsx / ArchiveToasts.tsx
│   │   ├── archiveData.ts       # seed data (empty) + storage keys
│   │   └── archiveStore.ts      # localStorage store (favorites/session/catalog)
│   ├── styles/
│   │   ├── archive.css          # scoped .umbra design system
│   │   ├── archive-detail.css   # detail/secondary pages
│   │   └── globals.css          # minimal reset + base
│   ├── assets/fonts/            # Manrope (self-hosted)
│   ├── App.tsx                  # root routes + legacy /archive redirect
│   └── main.tsx
├── index.html                   # title/meta: Umbra Archive
├── vite.config.ts
└── tsconfig.json
```

## Accessibility

Skip link, `<header>/<nav>/<main>/<footer>` landmarks, one `h1` per page, hot
pink `:focus-visible` rings, `aria-modal` mobile drawer and lightbox that trap
Tab and close on Escape, `aria-pressed` favorites, and body/meta contrast that
clears 4.5:1 on every surface. Verified with no horizontal overflow at 1440 and
390 px.

## Limitations

- Placeholder content only: no backend, no real media, no account system.
- Favorites and the demo session are per-browser `localStorage`, not synced.
- The catalog override key exists for testing; the shipping seed is empty.
