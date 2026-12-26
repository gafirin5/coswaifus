# DemoTube - clean-room video watch page + player

A self-contained frontend/UI prototype of a video watch page, an embeddable player and a
small dummy catalog. Everything here is original code and synthetic media: no content,
branding, assets or code from any third-party site was copied or downloaded.

The app lives in its own folder with its own `package.json`, so the existing Next.js
project at the repository root is untouched (it is excluded from the root `tsconfig.json`
and ESLint config).

## Stack

- Vite 7 + React 19 + TypeScript
- `hls.js` for adaptive HLS playback (lazy-loaded only for HLS videos)
- `react-router-dom` for client-side routing
- Plain CSS design system (dark theme, responsive, no UI framework)
- Static JSON as a tiny mock API (`public/api/videos.json`)
- Synthetic media generated locally with ffmpeg

## Quick start

```bash
cd cleanroom-video
npm install
npm run dev          # http://localhost:5173
```

Routes:

| Route       | Description                                                        |
| ----------- | ------------------------------------------------------------------ |
| `/`         | Landing page with the dummy catalog and search                     |
| `/d/:id`    | Watch page: iframe embed, metadata, actions, description, sidebar  |
| `/e/:id`    | Standalone embed player (full-viewport, no site chrome)            |
| `/archive`  | Umbra Archive home: hero, tier filters, sort, pagination, search `?q=` |
| `/archive/collection/:slug` | Collection viewer (plate stage, prev/next, thumbnails, lightbox, related) |
| `/archive/favorites` | Favorites shelf, synced from the local store                |
| `/archive/login` | Demo sign-in (validated, `?next=` redirect, signed-in state)   |
| `/archive/cosplayers` | Creator directory (empty state until creators exist)      |
| `/archive/characters` | Alphabetical character list with tier filter + search    |
| `/archive/popular` | Ranked chart of the most-viewed works                      |
| `/archive/info` | About page (principles, local sign-up form, roadmap)          |
| `/archive/tos` | Terms of use (placeholder, 18+ / fictional-content notice)    |
| `/archive/contact` | Contact form (local only, no backend)                     |

Demo ids: `neon-city` (HLS + MP4 + captions), `ocean-loop` (MP4), `sunset-loop` (MP4).

### Umbra Archive (local-only shell)

The archive is a self-contained route tree under `/archive`. It is a UI prototype:
all content arrays in `src/archive/archiveData.ts` are intentionally empty, so the
pages render designed empty states. State lives only in `localStorage`:

- `umbra:archive:favorites` — saved work/collection ids
- `umbra:archive:session` — the demo user `{ email, name }`
- `umbra:archive:catalog` — optional catalog override (used by tests/fixtures)

Home supports `?q=` search, `?tier=`, `?sort=`, and `?page=` (12 per page). Favorites
are shared across every page (cards, detail, header badge) through a small
`useSyncExternalStore` store. Login is a validated local demo (any valid email + a
6+ character password) with `?next=` redirect; there is no server and no password is
stored. Toasts render once from the layout so actions on any route share one corner.

## Build and serve

```bash
npm run build        # tsc --noEmit && vite build
npm run preview      # vite preview on http://localhost:4173
# or, without Vite:
npm run serve        # tiny static server for dist/ with SPA fallback + Range support
```

`dist/` is a static SPA: any static host works as long as unknown paths fall back to
`index.html`.

## Player features

- Big centered play/replay button, poster before the first play
- Loading spinner overlay while the stream buffers
- Play/pause, seek bar with buffered range, hover time tooltip and drag seeking
- Volume slider + mute, current/total time display
- Playback speed (0.5x - 2x)
- Quality selector for HLS renditions (Auto, 360p, 720p) with active-resolution badge
- Captions toggle (WebVTT track on `neon-city`)
- Fullscreen, responsive 16:9 layout, auto-hiding controls
- Keyboard shortcuts: `Space`/`K` play-pause, `←`/`→` seek 5s, `↑`/`↓` volume,
  `M` mute, `F` fullscreen, `C` captions, `0`-`9` jump to 0%-90%
- Click to play/pause, double-click for fullscreen
- HLS with MP4 fallback when `hls.js` cannot play the stream

## Embed <-> parent bridge

The watch page embeds `/e/:id` in an iframe and shows a live event log. Messages are
sent with `postMessage`.

Player -> parent (`EmbedOut` in `src/lib/embedMessages.ts`):

```
player:ready          { videoId, duration, hls, levels }
player:playing
player:paused
player:time           { currentTime, duration }   (throttled to 500ms)
player:ended
player:needs-gesture  (browser blocked unmuted autoplay)
player:quality        { quality }
player:error          { message }
```

Parent -> player:

```
{ type: "player:command", action: "play" | "pause" | "toggle" | "mute" | "unmute" | "seek", value? }
```

The bridge panel under the player has buttons that exercise every command.

## Dummy media

All clips and posters are generated by `scripts/generate-media.sh` (gradients + sine
tones + drawtext, no external footage):

```bash
npm run media        # requires ffmpeg on PATH and DejaVu fonts
```

- `public/media/demo-1/` - 24s clip, HLS ladder (360p/720p, 4s segments) + MP4 fallback,
  poster and WebVTT captions
- `public/media/demo-2/` - 16s MP4
- `public/media/demo-3/` - 12s MP4

The generated files are committed with the demo so it runs without ffmpeg; the script is
only needed to regenerate them.

## Verification

The verification script serves the production build, drives it with Playwright
(`playwright-core` + the system Chromium) and checks console/page errors, HLS playback,
the postMessage bridge, quality switching, captions, speed, volume, keyboard shortcuts,
fullscreen, progress-bar seeking and MP4-only playback.

```bash
npm run check        # build + verify
# or, against an existing build:
npm run verify
```

`CHROMIUM_PATH` overrides the browser binary (default `/usr/bin/chromium`); `PORT`
overrides the server port (default `4173`).

The admin section (step 5/5) additionally drives mock login, the dashboard, video
create/edit/delete persistence, user and comment actions, settings persistence and the
mobile drawer at 390 px.

Last run: **52/52 checks passed, 0 console/page/request errors.** Screenshots and the
machine-readable report are written to `screenshots/`:

```
screenshots/01-landing.png
screenshots/02-watch-poster.png
screenshots/03-watch-playing.png
screenshots/04-embed-poster.png
screenshots/05-embed-playing.png
screenshots/06-watch-mp4.png
screenshots/admin-01-login.png
screenshots/admin-02-dashboard.png
screenshots/admin-03-videos.png
screenshots/admin-04-video-editor.png
screenshots/admin-05-videos-bulk.png
screenshots/admin-06-users.png
screenshots/admin-07-comments.png
screenshots/admin-08-analytics.png
screenshots/admin-09-settings.png
screenshots/admin-10-public-maintenance.png
screenshots/admin-11-mobile-dashboard.png
screenshots/admin-12-mobile-drawer.png
screenshots/verify-report.json
```

## Admin panel (demo)

A complete, dark-theme admin console under `/admin`. It is entirely local mock data:
the state lives in `localStorage` (`demotube.admin.state.v1`), seeded from
`public/api/videos.json` on first visit. The public catalog is derived from the same
store, so published admin edits show up on `/`, `/d/:id` and `/e/:id` immediately.

- **Auth** — `/admin/login` with the demo credentials shown on screen
  (`admin@demotube.demo` / `demotube`); session in `localStorage`, protected routes,
  logout from the profile menu.
- **Shell** — sidebar (Dashboard, Videos, Users & Channels, Comments, Analytics,
  Settings), topbar with search, notifications and profile, plus a mobile drawer.
- **Routes** — `/admin` (dashboard), `/admin/videos`, `/admin/videos/new`,
  `/admin/videos/:id`, `/admin/users`, `/admin/comments`, `/admin/analytics`,
  `/admin/settings`.
- **Videos** — searchable/filterable/sortable table with pagination, bulk
  select/actions, create/edit form, publish toggle, delete-with-confirm, preview links
  to `/d/:id` and `/e/:id`.
- **Users, comments, analytics, settings** — role/status toggles and add/remove demo
  users; approve/hide/delete comments; per-video views/likes with SVG charts and range
  filter; branding, toggles and upload defaults with save/reset feedback. Maintenance
  mode shows a banner on the public site; downloads/comments toggles gate the watch page.

## Project layout

```
cleanroom-video/
├── public/
│   ├── api/videos.json          # mock catalog API
│   └── media/demo-{1,2,3}/       # synthetic MP4/HLS/poster/captions
├── scripts/
│   ├── generate-media.sh        # ffmpeg asset generation
│   ├── serve-dist.mjs           # static server for dist/
│   └── verify.mjs               # Playwright end-to-end checks
├── src/
│   ├── components/
│   │   ├── VideoPlayer.tsx      # custom HTML5/HLS player
│   │   ├── SiteHeader.tsx / SiteLayout.tsx
│   │   ├── VideoCard.tsx
│   │   └── icons.tsx
│   ├── admin/                   # admin store, shell, pages, charts, icons
│   ├── lib/                     # mock API, hooks, formatters, postMessage types
│   ├── pages/                   # Landing / Watch / Embed / NotFound
│   ├── App.tsx
│   ├── main.tsx
│   └── styles.css
├── index.html
├── vite.config.ts
└── tsconfig.json
```

## Limitations

- Mock data only: no real backend, auth, signed tokens, heartbeat or DRM. The catalog is
  one static JSON file and the "download" links are the local demo files.
- Media is synthetic and short; HLS quality switching depends on `MediaSource` support
  (hls.js), otherwise the player falls back to the progressive MP4.
- Captions exist only for `neon-city`.
- The `hls.js` chunk is ~597 kB minified (~187 kB gzip); it is lazy-loaded only when an
  HLS video is opened, so the initial bundle stays ~292 kB.
- Fullscreen behavior depends on the host page's iframe `allow="fullscreen"` attribute.
- The admin panel has no real backend: login is a single demo account, and all data is
  local `localStorage` mock data. Analytics figures are deterministic derivations of the
  demo view counts, not measured telemetry.
