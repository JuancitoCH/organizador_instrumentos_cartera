---
name: web-platform-baseline
description: Use modern, cross-browser (Baseline) HTML, CSS and JavaScript instead of legacy patterns when writing or reviewing frontend code in this project. Use before adding UI code, styles, dialogs, menus, tooltips, layout, or DOM helpers.
---

# Modern web platform for this project

This app is vanilla TypeScript + CSS shipped as one HTML file (target `es2022`, evergreen Chrome, Edge, Firefox and Safari). Prefer the platform feature in the left column; reach for the legacy pattern only with a written reason.

## Prefer → instead of

| Use | Instead of |
|---|---|
| `<dialog>` with `showModal()`, `::backdrop`, `closedby` / Escape handling | Hand-rolled overlays with manual focus traps and `z-index` stacking |
| `popover` attribute + `popovertarget` (menus, help bubbles, toasts) | Absolutely positioned divs toggled with classes |
| `inert` on background content | `aria-hidden` + tabindex juggling |
| `<details>`/`<summary>` (with `name` for exclusive groups) | JS accordions |
| CSS nesting, `:has()`, `:is()`, `:where()` | Extra classes toggled from JS to style parents |
| Container queries (`@container`, `cqi`) | Viewport media queries for component-level layout |
| `color-mix()`, `oklch()`, `light-dark()` with `color-scheme` | Duplicated hex palettes, Sass color functions |
| Logical properties (`margin-inline`, `inset-block`) | Physical `left/right` when direction does not matter |
| `text-wrap: balance` (headings) / `pretty` (paragraphs) | Manual `<br>` |
| `@starting-style` + `transition-behavior: allow-discrete` | JS timeouts to animate `display` changes |
| `structuredClone`, `Object.groupBy`, `Array#toSorted`/`with`, `Set` methods | Lodash-style helpers |
| `AbortController` / `AbortSignal.timeout()` / `AbortSignal.any()` | Manual timers racing promises |
| `Intl.NumberFormat`, `Intl.DateTimeFormat`, `Intl.RelativeTimeFormat` | String concatenation for numbers and dates |
| `Promise.withResolvers()` | Deferred-object helpers |
| `URL.canParse()` | try/catch around `new URL` |
| `crypto.randomUUID()` | Math.random ids |
| Event delegation on `root` (already used in `src/presentation/app.ts`) | One listener per rendered element |

## Rules for this codebase

- Money, quantities and FX stay in `decimal.js` and strings; `Intl.NumberFormat` only at the display edge (`src/presentation/format.ts`).
- Respect `prefers-reduced-motion` and `prefers-color-scheme`; the app also has an explicit `data-theme` override on `<html>`.
- Keep focus visible (`:focus-visible`) and keyboard paths complete; every icon-only button needs an accessible name.
- No new runtime dependency without an ADR in `docs/03-decisions.md`: the single-file bundle is a product constraint.
- Avoid deprecated APIs: `document.execCommand`, `unload` events, synchronous XHR, `keyCode`/`which`, `escape()/unescape()`, `substr`, `<marquee>`/`<center>`, `-webkit-` prefixes where unprefixed exists.
- Check support on https://web.dev/baseline or MDN's Baseline badge when a feature is newer than 2023.
