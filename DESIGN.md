# Design

## Surface

Coswaifus Archive, a standalone gallery shell served at the site root (`/`). Mode:
**Experience** (the visitor is inside the work; chrome recedes). Dark theme is
mandated by the brief.

## Direction contract

**THESIS:** The archive as a bold, flat index plate: near-black ground, a single
hot-pink accent, hard offset shadows, and chunky uppercase headings — confident
even with zero content. It refuses both the neon-on-black media-grid default and
the generic dashboard card stack.

**OWN-WORLD:** Near-black ground (`#1a1b1e`), two-step surfaces (`#25262b` cards,
`#2c2d33` hover), white text, a hot-pink stamp (`#fe90e8`) for primary action and
focus, gold / sage / rose tier tints, and white hairline rules. One typeface
throughout — Manrope, weighted 800-900 and set uppercase for headings. Cards carry
a `4px 4px 0` black offset shadow; buttons and badges carry a `2px 2px 0` offset
plus a 2px white border. 4px radii. Recognizable with all copy removed by its
flat near-black field, hard black offset shadows, and uppercase sans headings.

**STORY:** The visitor understands immediately that this is a curated character-work
archive, sees exactly where works, tiers, creators, and charts will live, and can walk
from the grid into a full collection viewer without hitting a dead end. The primary
action is opening the collection preview.

**FIRST VIEWPORT:** Masthead (brand, search, Favorites/Login), then a single-column
hero: a large uppercase headline and supporting copy with a hot-pink primary CTA and
three live counts (works / collections / creators). A single off-axis hairline rule
sits in the top-right as a printed-plate margin — no tiled grid. Below it the collections
section opens with tier tabs, a sort control, and the work grid or its designed empty
state.

**FORM:** Code-led editorial archive index, derived directly for this brief; no
concept-seed round was run in this dispatched session. seed: none (unavailable)

**FINISH:** "unreviewed and undocumented is unfinished; this build ends with the finish
review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--u-bg` | `#1a1b1e` | page ground |
| `--u-bg-raise` | `#202127` | footer |
| `--u-panel` | `#25262b` | cards, panels |
| `--u-panel-2` | `#2c2d33` | hover surface |
| `--u-line` | `rgba(255,255,255,.08)` | hairlines |
| `--u-line-2` | `rgba(255,255,255,.16)` | strong borders |
| `--u-text` | `#ffffff` | primary text |
| `--u-muted` | `#9ca3af` | secondary text |
| `--u-faint` | `#949dad` | labels, meta (≥4.5:1 on every surface) |
| `--u-accent` | `#fe90e8` | primary action, focus, stamp |
| `--u-accent-soft` | `#ffb8f0` | accent text on dark |
| `--u-accent-hover` | `#f7cb46` | primary-button hover fill (gold) |
| `--u-ink` | `#14141a` | text on accent |
| `--u-gold` | `#f7cb46` | lewd tier |
| `--u-sage` | `#99e885` | innocent tier |
| `--u-plum` | `#b48aa8` | placeholder tint |
| `--u-shadow-color` | `#0b0b0d` | offset-shadow ink |

Radii: `4px`. Offset shadows: `--u-shadow` = `4px 4px 0` (cards),
`--u-shadow-sm` = `2px 2px 0` (buttons, badges). Max width: `1280px`. Spacing
rhythm is section-based with `clamp()` so mobile keeps the same proportions.

All visual tokens and rules are scoped under `.coswaifus` (selectors also accept
the legacy `.umbra` root class) so the shell is portable;
`src/styles/globals.css` provides only a minimal reset (box-sizing, base body
colors, `a`/`button` inheritance) for the standalone page.

## Type

- One family: self-hosted **Manrope** (variable), 400-900, throughout.
- Headings: 800-900, uppercase, tight tracking (-0.02em) on large sizes, `+0.06em`
  only on section headers. Body stays sentence case.
- Functional micro-text never drops below 11px (0.6875rem). Tabular numerals for
  counts and ranks.
- Body measure is capped (48-62ch) and headings use `text-wrap: balance`; paragraphs
  use `text-wrap: pretty`.

## Components

- **Masthead**: brand + eclipse mark, underline search, Favorites/Login links.
- **Empty plate**: layered soft linear gradients (four tint variants), concentric
  ring watermark, image mark and "No image" label. No raster assets.
- **Tier badge**: pill chip, one color per placeholder tier.
- **Work card**: 3:4 plate, tier badge, skeleton title, avatar + creator line,
  "0 views". `4px 4px 0` black offset shadow. The whole card links to the preview.
- **Primary button**: hot-pink fill, 2px white border, `2px 2px 0` black offset
  shadow, 4px radius, uppercase 800. Secondary buttons mirror it on the dark panel.
- **Trending list**: ranked two-column ordered list of ten empty rows.
- **Recently updated**: horizontally scrolling skeleton strip.
- **Collection viewer**: large empty stage with disabled prev/next, filmstrip,
  sticky info sidebar (tiers, title, creator, stats, actions, tags, metadata),
  related placeholder grid.
- **Footer**: Popular Tags (empty tag-cloud placeholders), Quick Links (with a
  discreet Studio link), Community, copyright, and 18+ disclaimer.
- **Studio sign-in gate (`/studio` signed out)**: same flat dark panel world in
  a split auth frame — brand/lede with Studio tool points on the left and an
  "Admin sign in" panel on the right with show/hide password toggle, "Keep me
  signed in for 7 days" checkbox, friendly error/notice region and a full-width
  primary submit. Checking state uses the eclipse mark, status line and slim
  progress bar. Collapses to a single column below 900px; no credential hints
  or third-party sign-in.
- **Studio desk (`/studio` signed in)**: same flat dark panel world in an
  Operate mode. Masthead with live work/photo/collection counts, session
  status/expiry plus Sign out, Works / Collections / Backup & restore tabs, a
  rail of independently scrollable selectable rows on desktop (cover thumb,
  title, creator, tier, counts, Public/Delete actions) and a workbench holding
  the work form, an outlined dropzone with real photo cards (cover badge,
  dimensions, set-cover/up/down/delete controls), a minimal collection form,
  and designed destructive-confirm dialogs. No separate admin-dashboard styling.

## Routing & legacy links

Root routes: `/`, `/collection/:slug`, `/favorites`, `/login`, `/cosplayers`,
`/characters`, `/popular`, `/info`, `/tos`, `/contact`, `/studio`. All header/footer/internal
links target the root routes. Legacy `/archive` and `/archive/*` links still
resolve via a client-side redirect that strips the prefix and preserves search
and hash, so old tunnel links keep working without a reload.

## 18+ age gate (component contract)

`AgeGate` renders a full-screen blocking overlay before any public route content:
brand/eyebrow "18+", headline "This archive is for adults only", one short
paragraph, a primary confirm ("I am 18 or older — Enter"), a secondary decline
("I am under 18 — Leave") and a small link to `/tos` plus a "Reset age
confirmation" action. It uses the shell palette (`#1a1b1e` ground, `#25262b`
panel, 2px white chrome, 4px radius, hard `10px 10px 0 #0b0b0d` offset), Manrope
800-900 uppercase, and respects `prefers-reduced-motion`. Acceptance is the only
path: it writes the `coswaifus:archive:age-ok` key and reveals the app; decline and
Escape redirect to Google without rendering content, and returning (back button)
re-gates. The gate is mounted once above `Routes` in `App.tsx` and is exempt on
`/studio`; the underlying shell is `inert` while open.

## Taxonomy profiles

`/cosplayers/:slug`, `/characters/:slug` and `/tags/:slug` reuse the directory
hero (breadcrumb, uppercase `h1`, lede, stat tiles) with three profile-specific
atoms in `src/styles/archive-taxonomy.css` (`ut-` prefix): a framed 3:4 cover
plate (`2px` white chrome, hard offset shadow, accent kind label), a
description blurb marked by a 3px pink bar (only rendered when the catalog has
a real description), and "Keep browsing" cross-link panels (cosplayers,
characters, collections, tags) as hairline rows or accent `#tag` chips. No
invented copy or imagery: covers come from the most-viewed work, blurbs from
collection descriptions. The hero intentionally has no tracked-caps eyebrow chip
above the headline; the breadcrumb carries the profile kind. Tier tabs, sort,
grid (4→3→2 columns) and pagination reuse the home/directory atoms.

## Accessibility

- Skip link, `<header>/<nav>/<main>/<footer>` landmarks, one `h1` per page.
- `:focus-visible` rings in hot pink on every interactive element.
- Disabled controls keep their accessible names; decorative skeletons are
  `aria-hidden` with visually hidden status text.
- Mobile drawer, plate lightbox and Studio destructive-confirm dialogs are modal
  dialogs (`aria-modal`), trap Tab, close on Escape, and return focus to the
  trigger. Studio photo reorder buttons work from the keyboard and keep focus on
  the moved photo; delete moves focus to the next photo or upload control. The
  sign-in gate has one `h1`, an `aria-pressed` password reveal, a labelled
  remember checkbox, `role="alert"` errors and `role="status"` checking/notice
  text.
- Favorites use `aria-pressed`; toasts live in one `role="region"` viewport rendered
  once by the layout so every route shares the same corner.
- Body/meta contrast clears 4.5:1 on every surface; the one 11.52px notice was
  raised to 12.5px.
- All routes verified with no horizontal overflow at 1440, 768 and 390px.
- Impeccable detector on the public routes and Studio at 1440x900 and 390x844:
  only intentional `hard-offset-shadow` advisories remain (the neobrutalist
  direction); no other findings.
