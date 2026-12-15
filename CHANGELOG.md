# Changelog

All notable changes to Lumen PDF Annotator are documented here.

## 1.0.39 — 2026-12-15

- Build the word-aligned selection text with Obsidian's element helpers and a stylesheet variable instead of raw DOM calls and inline letter-spacing, resolving the `prefer-create-el` source warning. Selection, highlights, search and extension behave exactly as in 1.0.38.

## 1.0.38 — 2026-12-15

- Decide what to draw while scrolling from how long each page actually takes to render, instead of fixed delays. Typical pages are drawn at full detail during the scroll itself, so fast flings no longer leave blank pages and pages are sharp as soon as scrolling stops; very expensive pages still fall back to quick previews. Works the same on desktop and mobile.
- Align selectable text with the printed words. The bundled PDF worker now reports where each glyph is drawn, and each word of the invisible text layer is fitted to it, so selections, new highlights and search marks start and end on the visible letters at every zoom. Selected text, saved quotes and existing annotations are unchanged.
- Keep extension order for older highlights. Highlights saved without text positions, or previously extended by the position fallback, now recover them from their own marks when the recovered text exactly matches the saved quote, so text added before a highlight is placed before it even on multi-column pages. Otherwise the existing behaviour is used.

## 1.0.37 — 2026-12-14

- Keep pages painted while scrolling at reading pace. Blank pages now receive their quick preview during the scroll instead of after it stops, on desktop and mobile; fast flings still skip that work until they slow down.
- Prefetch one screen above and below the visible pages, so a steady scroll reaches pages that are already drawn.
- Show recently read pages again instantly when scrolling back. Finished page canvases are kept within a fixed memory budget (about 96 MB on desktop, 32 MB on mobile), cleared on zoom changes and when the mobile app moves to the background.
- Render a restored reading position at full detail as soon as the PDF opens, draw on-screen pages before prefetched ones, and sharpen pages sooner after scrolling stops. Rendered pages, annotations, themes and text selection are unchanged.

## 1.0.36 — 2026-11-09

- Use Obsidian's element helper when creating the editable annotation page-number input.

## 1.0.35 — 2026-11-09

- Edit annotation page numbers from annotation cards and editors on desktop and mobile.
- Choose whether annotation pages display their PDF positions or the PDF's printed page labels. Manually entered page numbers remain visible regardless of this preference, which is stored in the vault.
- Keep annotation colour filters visible without hovering.

## 1.0.34 — 2026-11-03

- Remember each PDF's chosen annotation colour across highlights and restarts. PDFs without a saved choice use the vault's default annotation colour, initially Yellow.
- Float the compact 276 × 38 px mobile palette beside selected text. Open a separate vertical picker for the other four colours, with a theme-accent outline around the current swatch.
- Reuse the PDF's existing metadata read for colour memory and reposition the palette without rendering PDF pages again.

## 1.0.33 — 2026-11-03

- Anchor the desktop selection palette to selected text in either drag direction, with a 16px gap below when space allows. Switch above as space changes and keep the controls within the viewport and reader pane, including multiline and multipage selections.
- Keep the palette available when selecting text again, including reversing over the same text, while a plain click still dismisses it.
- Coalesce placement updates during scrolling and resizing, using bounded geometry reads without rerendering the PDF or annotation canvases.

## 1.0.32 — 2026-11-02

- Match the editable current-page number to the existing total-page text size on desktop, phone, and tablet. Keep the native number input, support four-digit page counts, and retain a 16px native input font on mobile to avoid iOS focus zoom.
- Keep the PDF stationary while the compact phone toolbar expands or collapses. The toolbar and its panels still animate, while document clearance and scroll height stay fixed; mobile page navigation lands below the toolbar.

## 1.0.31 — 2026-11-02

- Use explicit flex wrappers and grid gaps for the mobile toolbar to resolve CSS compatibility warnings while preserving the compact phone layout and the existing tablet and desktop controls.

## 1.0.30 — 2026-11-02

- Add a compact phone toolbar with 26px controls, a 67px expanded height, and a 38px collapsed height. The themed chevron smoothly hides or reveals the lower tools row, including the table of contents, while page navigation and the zoom percentage stay available. Desktop and tablet toolbars retain their existing layouts.
- Add **Default mobile toolbar** with Expanded and Collapsed options. Remember each PDF's last toolbar state immediately on this device, including across Obsidian restarts and PDF renames or moves; saved states take precedence over the default without adding vault sync files.
- Hide the mobile PDF scrollbar while preserving native touch scrolling, and keep the toggle background clear during taps, hover, and focus. Keyboard focus indicators and reduced-motion preferences remain supported.

## 1.0.29 — 2026-10-29

- Store each device's reading position in its own `reading-position.<device-id>.json` file inside each PDF bundle. Devices read the newest synced page while writing separate files, preventing Git merge conflicts on the shared position file. Keep reading 1.0.28's shared JSON and older Markdown/plugin-state positions for migration.
- Keep zoom preferences in device-local storage and migrate existing zoom settings from plugin data. Page and zoom changes no longer rewrite `data.json`.

## 1.0.28 — 2026-10-29

- Store each PDF's shared page in `reading-position.json` beside its annotation bundle under `.lumen-pdf/`. No separate reading-state folder or Markdown notes are created; GitSync can carry this hidden JSON with the existing bundle. Desktop and mobile zoom preferences remain device-specific.
- Import the newest page from 1.0.27's existing state files the first time each PDF is opened, then save future progress beside that PDF's bundle.

## 1.0.27 — 2026-10-29

- Share the last-read PDF page between desktop and mobile through ordinary Markdown files in `Lumen PDF state/`, so vault Git sync can carry reading progress without syncing plugin settings. Keep zoom and mobile fit-to-width preferences separate, migrate the newest existing page, and refresh an idle reader after synced files arrive.
- Prevent a stale tab, zoom-only change, or background flush from replacing a newer page read on another device. Content-based state continues to work after a PDF is renamed or moved.
- Reduce mobile annotation-open memory peaks by restoring snapshots one record at a time, replaying journals without splitting the whole file, and finishing annotation restore before PDF parsing begins. Release replaced or canceled PDF and dense-annotation canvas backing stores immediately.
- Add two-finger mobile PDF pinch zoom from 25–400%, anchored to the moving finger midpoint. Existing page layers preview the gesture together, then nearby pages render once at the final scale; one-finger scrolling, text selection, and fit-to-width reset remain available.

## 1.0.26 — 2026-10-23

- Remove the stray vertical selection strip at the PDF page margin by keeping PDF.js line-break elements transparent during text selection. Selected text and saved annotation geometry remain unchanged on desktop and mobile.

## 1.0.25 — 2026-10-22

- Keep the same PDF page and reading position when changing zoom with toolbar buttons, commands, or reset on desktop and mobile (issue #22). Desktop touchpad pinch continues to zoom around the pointer.

## 1.0.24 — 2026-10-15

- Let table-of-contents rows grow with wrapped chapter titles, so the title, selection background, and following entry no longer overlap. Single-line rows keep their existing minimum height on desktop and mobile.

## 1.0.23 — 2026-10-15

- Add an off-by-default setting for vault-wide search of Lumen annotations (issue #19). When enabled, Lumen creates and maintains searchable Markdown copies of highlights and notes for Obsidian Search and Omnisearch, with links to the exact PDF annotations.
- Build existing search copies in the background without reading source PDFs, update after a short edit pause, and remove only generated copies when disabled. Annotation records, source PDFs, manual exports, and their storage format remain unchanged.
- Highlight matching words in annotation-panel search cards, including long quotes and notes where the match would otherwise be clipped. Page-number and tag-only matches are also visible in results.

## 1.0.22 — 2026-10-09

- Add desktop trackpad pinch and Ctrl+wheel PDF zoom around the pointer, with 1% scale precision, saved zoom, and the existing 25% button stops (issue #15). Ordinary scrolling and mobile touch behavior remain unchanged.
- Preview zoom by scaling the existing PDF, text, search and annotation layers together, then re-render nearby pages after the gesture settles.

## 1.0.21 — 2026-10-09

- Recover selectable text, PDF search and newly selected quotes when an embedded TrueType font supplies validated standard glyph names for a missing or NUL Unicode mapping. Recovery uses the bundled PDF worker, leaves painted glyphs and source PDFs unchanged, and runs without OCR or downloads.
- Preserve old saved quotes and annotations. Page range versions prevent old offsets from being combined with expanded repaired text; extending such a mark uses its saved geometry. Unaffected pages retain exact range-based overlap handling.
- Keep the annotation inspector's virtual scroll spacer mounted while cards update, fixing a scrollbar that jumps back before the list advances (issue #14).

## 1.0.20 — 2026-10-08

- Preserved word spacing across selected PDF lines and expanded correctly mapped Latin ligatures without changing mathematical or superscript characters. Unmapped glyphs appear as `�` rather than silently disappearing; PDFs with missing character mappings still require a corrected text layer to recover their letters.
- Made long quotes scrollable in the compact annotation editor, including touch and keyboard scrolling.
- Put the bold highlighted quote first in inspector cards, followed by the annotation note in regular text.
- Ordered new annotation extensions by their original page-text positions, including selections before a mark, overlapping text, repeated words, and multiple pages. New cross-page selections share one logical annotation.
- Preserved existing snapshots and journals without rewriting their quotes or migrating their groups. Optional source anchors improve new annotations; older annotations continue to extend using their saved page and mark positions.

## 1.0.19 — 2026-09-25

- Improved PDF outline heading validation so body mentions, printed contents rows, running headers, and text from separate columns are less likely to be mistaken for the heading itself.
- Matched full headings more reliably across wrapped lines, ligatures, and accented text while keeping the PDF's original bookmark titles and hierarchy.
- Kept the table of contents hidden for PDFs without navigable bookmarks and preserved the original bookmark destination when a nearby heading cannot be confirmed.

## 1.0.16 — 2026-09-22

- Wrapped long table-of-contents headings while reserving their page-number column.
- Removed the table-of-contents hover tooltips while keeping its search, close control, and heading rows accessible.
- Restored the saved PDF page only after its reader is ready and visible, including cold starts that open another note in a new tab. Reader-position and settings writes now share a serialized, merged save path so one cannot erase the other.

## 1.0.15 — 2026-09-21

- Added a floating, searchable table of contents for PDFs that provide an outline, with source hierarchy indentation and muted physical page numbers that match the editor toolbar.
- Resolved direct and named PDF destinations to their exact page and within-page coordinates, including XYZ, FitH, FitV, and FitR destinations.
- Corrected stale outline destinations by checking for the exact heading on the declared page and a bounded nearby range; navigation keeps the target page in view and falls back to the PDF destination when no exact heading is found.
- Kept the outline button hidden for PDFs without a navigable outline and made search, outline, and annotation panels coordinate cleanly on desktop and mobile.
- Replaced the three theme buttons with one compact current-theme icon and a Light, Sepia, and Dark menu.
- Deferred outline loading until the reader is ready, with cached page resolution, bounded concurrency, cooperative yielding, and deferred row rendering for large outlines.

## 1.0.12 — 2026-09-02

- Enabled installation on iOS and Android without changing the established desktop reader path.
- Added phone and tablet layouts with fit-to-width startup, safe-area-aware toolbars and bottom sheets, keyboard-aware annotation editing, native touch selection capture, and long-press annotation menus.
- Kept mobile and desktop page/zoom state separate so synchronized plugin data cannot transfer a phone scale into a desktop reader.
- Added mobile-specific canvas, search-cache, inspector-overscan, dense-mark, and near-page limits, plus background render cancellation and journal flushing.
- Added PDF.js-managed mobile worker startup with its built-in loopback fallback for WebViews that reject direct worker creation.
- Kept search, annotation panels, and the individual editor above the mobile keyboard using Obsidian's native keyboard metrics with visual-viewport and conservative fallbacks, without re-fitting or re-rendering the PDF during keyboard animation.
- Kept the PDF reader visible behind keyboard-focused panels on Android WebViews that resize the Obsidian leaf, avoiding the large black region beneath Find in PDF and the annotation inspector.
- Replaced the ambiguous mobile theme dots with labelled Light, Sepia, and Dark controls.

## 1.0.11 — 2026-08-29

- Repaired release packaging with a valid dependency lockfile so automated reviews can resolve the existing TypeScript and Obsidian dependencies correctly.
- Restored GitHub provenance attestations for the JavaScript and CSS release assets.
- Made no source-code, stylesheet, feature, appearance, storage, or performance changes from 1.0.10.

## 1.0.10 — 2026-08-29

- Replaced stylesheet priority flags with scoped, higher-specificity equivalents while preserving every existing visual value and interaction state.
- Removed the final source-code review warning without changing the bounded PDF search-cache eviction behavior.
- Kept PDF.js network and base64 capabilities intact because stripping them could break valid documents; Lumen continues to load PDF bytes locally with auto-fetch and worker fetch disabled.

## 1.0.9 — 2026-08-28

- Added official ESLint tooling, PDF.js declarations, safer data normalization, and typed view-state restoration while preserving the existing runtime behavior and UI.
- Added declarative settings definitions for Obsidian settings search without changing the four existing settings, controls, or their appearance.
- Limited future release artifacts to `main.js`, `manifest.json`, and `styles.css`, with GitHub provenance attestations for the JavaScript and CSS artifacts.
- Made no runtime feature, performance architecture, or CSS changes in this review release.

## 1.0.8 — 2026-08-25

- Added an opaque, content-sized selected-text preview beneath the floating extension confirmation; only its text is muted, and long quotes wrap and grow vertically within a bounded surface.
- Supplied PDF.js's required text-layer scale factor so caret hit-testing, quote extraction, selection geometry, and extension previews remain aligned across zoom levels.
- Replaced proportional-character estimates with exact rendered text-range geometry for Find in PDF marks on visible pages, keeping the lightweight whole-document index for large-file performance.
- Centred short extension-preview surfaces beneath their confirmation controls while preserving content-sized growth for longer selections.
- Preserved narrow and zero-width PDF.js glyph-boundary rectangles when capturing selections, then safely coalesced adjacent fragments so punctuation remains part of the visible mark.
- Retained the page and zoom restoration introduced in 1.0.7 while correcting release metadata for both versions.

## 1.0.7 — 2026-08-25

- Remembered the last page and zoom level for each PDF and restored them when the document reopens.

## 1.0.6 — 2026-08-24

- Paused new page rendering during active scrolling and cancelled stale canvas and text-layer work as soon as a page leaves the render window.
- Replaced the FIFO page renderer with a direction-aware, visible-page-priority queue limited to one canvas job at a time.
- Added a low-resolution preview after scrolling settles, followed by an idle high-detail canvas and selectable text layer without replacing a ready canvas prematurely.
- Yielded PDF.js render continuations to animation frames so long page paints do not monopolize the interface thread.
- Reduced dense-mark DOM pressure, paced dense canvas overlays during scrolling, and delegated annotation pointer events from one page-container listener.
- Released canvas backing stores and PDF page resources during unmount, zoom, and teardown.
- Verified rapid forward and reverse scrolling in Obsidian with a synthetic 3,000-page PDF: no sampled frame exceeded 34 ms, with a worst sampled gap of 33 ms.

## 1.0.5 — 2026-08-24

- Removed the automatic vault-wide legacy-note scan from PDF open; legacy import is now an explicit command.
- Replaced eager per-page canvases, text layers, annotation layers, and listeners with batched lightweight page shells and delegated events.
- Limited normal viewport rendering to two concurrent page mounts and fixed off-screen teardown so canvases, PDF page proxies, text layers, render tasks, and hit indexes are actually released.
- Added a direct windowed recency index for the default annotation inspector, keeping visible-card lookup within a frame at 250,000 annotations.
- Added bounded least-recently-used PDF search text caching and cleanup of non-visible page resources.
- Added stable file metadata caching so unchanged PDFs are not re-hashed on every open.
- Made full PDF recovery copies optional, disabled them by default, and moved enabled copies off the document-open critical path.
- Replaced automatic close-time Markdown snapshot rebuilds with bounded journal flushes and faster compact JSON checkpoints.
- Added fallback from corrupt compact snapshots through the previous snapshot and legacy Markdown recovery data.
- Removed per-page zoom layout animations that scaled poorly with documents containing thousands of pages.
- Fixed the expanded inspector detail remaining open after its annotation was deleted.
- Verified the production bundle with a synthetic 3,000-page PDF, rare-match full-document search, rapid distant-page navigation, and 100,000/250,000-annotation workloads.

## 1.0.0 — 2026-08-23

- Initial public release.
- Added near-viewport PDF rendering with bounded canvas memory.
- Added direct page navigation, compact zoom controls, and light, sepia, and dark themes.
- Kept the selected PDF theme across Obsidian restarts and preserved the vault accent colour on plugin buttons across every PDF theme.
- Added cancellable contextual full-PDF search.
- Added highlight, underline, dashed underline, dotted underline, strike-through, box, comment, colour, note, tag, copy, and delete workflows.
- Changed the selection palette so colour and mark type can be chosen independently before an explicit Apply or Apply-and-note action; colour swatches remain visible on hover.
- Added exact on-page highlighting for PDF search matches, with a stronger marker for the opened result.
- Added right-click Markdown links that reopen and reveal an exact saved highlight.
- Added post-creation annotation extension on the same page or across PDF pages, stored as page-indexed segments under one logical annotation.
- Added click-to-place page notes and persistent PDF themes.
- Added a virtualized annotation inspector and individual annotation editor.
- Added inspector colour filters and newest, oldest, or page ordering.
- Added indexed annotation search, mutation-order sorting, dense-page canvas fallback, spatial mark hit-testing, and cooperatively yielded restore/journal/checkpoint work for six-figure workloads.
- Added local SHA-256 document bundles with Markdown snapshots, a recovery copy, an append-only journal, export, verification, restore, and compatible legacy import.
