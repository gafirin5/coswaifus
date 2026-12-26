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

Lives inside the existing DemoTube Vite + React clean-room workspace as its own route tree (`/archive`). No backend, no real media, no account system yet. All content lists are intentionally empty and read from one data module.

## Capabilities and Constraints

- Routes: archive home, collection viewer, favorites empty state, placeholder login.
- Empty-state placeholders only: gradient covers, skeleton lines, neutral tier badges (All / Innocent / Lewd / Sinful).
- No real images, no external media, no third-party text or branding.
- Data arrays and document lists are empty by design; filling `src/archive/archiveData.ts` is the only step needed to make the UI real.
- Existing DemoTube watch, embed, and admin features must keep working.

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
