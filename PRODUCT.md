# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Inferred from the brief: adults (18+) who browse an archive of fictional character works, plus the creators who would eventually publish collections. The current surface is a UI shell, so the primary job today is evaluating structure, hierarchy, and empty states rather than completing a real task.

## Product Purpose

Umbra Archive is a dark, editorial gallery shell for character works: a collection grid, tier filters, a weekly chart, creator and collection pages. Success for this iteration means the empty archive still feels intentional, navigable, and complete.

## Positioning

An archive treated like a printed art index: plate numbers, hairline rules, quiet typography, and deliberate empty states instead of a generic media grid.

## Operating Context

A standalone Vite + React app served at the site root (`/`), split out of the DemoTube workspace into its own project. No backend, no real media, no account system. All content lists are intentionally empty and read from one data module (`src/archive/archiveData.ts`). Favorites and the demo sign-in live only in the browser's `localStorage`; there is no server account.

## Capabilities and Constraints

- Routes: `/` (home), `/collection/:slug`, `/favorites`, `/login`, `/cosplayers`, `/characters`, `/popular`, `/info`, `/tos`, `/contact`. Legacy `/archive` and `/archive/*` links redirect to the matching root route.
- Empty-state placeholders only: gradient covers, skeleton lines, neutral tier badges (All / Innocent / Lewd / Sinful).
- No real images, no external media or hotlinks, no third-party text or branding.
- Data arrays and document lists are empty by design; filling `src/archive/archiveData.ts` is the only step needed to make the UI real.
- Local demo state only: `umbra:archive:favorites`, `umbra:archive:session`, and an optional `umbra:archive:catalog` override for tests.

## Brand Commitments

Placeholder brand name "Umbra Archive", invented for this shell. Voice is quiet, editorial, and neutral. The 18+ notice appears in the footer and on collection metadata.

## Evidence on Hand

No real content, testimonials, or media. Placeholder copy and CSS-gradient covers only, by instruction.

## Product Principles

1. Empty is a designed state, not a missing one.
2. Structure before inventory: the shell should read well with zero works.
3. Editorial restraint over dashboard density.
4. Accessibility and focus states are part of the look, not a later pass.

## Accessibility & Inclusion

Keyboard-first navigation, a skip link, visible focus rings, semantic landmarks, one `h1` per page, labeled controls, and contrast checked with the Impeccable detector at desktop and mobile widths.
