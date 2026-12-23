# PDF text search

PDF tabs use a lazy PDF.js viewer because the previous native PDF iframe did not
provide a consistent find interface across WKWebView and WebView2.

A PDF tab loads the asset directly through PDF.js. Text buffers and CodeMirror
remain unloaded. The `search.focus` shortcut opens Find with Cmd-F on macOS
or Ctrl-F on Windows and Linux. A shortcut pressed before the pane loads stays
queued until its handle attaches. Switching tabs cancels that request.
Other files retain CodeMirror search. Enter and Shift-Enter navigate matches
across pages. Escape closes the field. Matches are highlighted and counted. Case-sensitive
and whole-word matching follow the interaction model reviewed in Pdfcraft.
Search requires a PDF text layer; this implementation does not add OCR.

The engine, worker and viewer CSS load only when a PDF is visible. Hiding a
tab detaches the viewer and cancels its UI callbacks immediately. If PDF.js
is still initializing pages, it gets up to 150 ms to finish before the worker
is destroyed. The next tab opens independently. React retains the current
page, query and find controls. Rendering is capped at 4,194,304 canvas pixels
per page. PDF scripting and annotation editing are not
installed. External PDF links are disabled; the toolbar can reveal the original
file in the OS file manager.

CMaps, standard fonts, image decoder WASM, ICC profiles, annotation images and
license notices are emitted from the pinned dependency into `dist/pdfjs/`.
No CDN is used. `connect-src` permits only the existing application origins and
the specific Tauri asset origins needed to fetch local PDFs. The PDF worker uses
the existing `worker-src 'self' blob:` policy.

The PDF code and worker have a separate 650 kB gzip budget. Support assets
are measured separately from JavaScript. The main and settings budgets
include their complete preload graphs. See [startup performance](startup-performance.md).

Verification for v1.0.4:

- Regression tests cover macOS/Windows shortcut dispatch, search routing,
  cancellation during loading, failed loads and worker destruction.
- The eager graph test excludes PDF.js from both window startup paths.
- Development and production browser tests use Mozilla PDF.js's public
  `tracemonkey.pdf` fixture. A `trace` query finds 416 matches; case-sensitive
  search finds 339, and whole-word case-sensitive search finds 261.
- Browser tests cover highlighting, forward/backward traversal, page wrapping,
  Escape, hidden-tab cleanup, page restoration, invalid files and the configured
  CSP. Windows URL tests use an encoded local path with Chinese characters,
  spaces and a `#` character.
- Browser platform flags exercise both shortcut configurations. They are not
  native WKWebView/WebView2 desktop interaction tests. Windows and macOS CI run
  the PDF shortcut, lifecycle and integration regression tests.

Reference fixture:
https://github.com/mozilla/pdf.js/blob/master/test/pdfs/tracemonkey.pdf

## Refresh and reference previews

An unmodified primary-pointer press on blank PDF space clears the document's
native text selection. Text, interactive controls, modifier-assisted gestures,
and selections belonging to other surfaces are left to their normal handlers.

Each PDF tab uses a unique asset cache key and increments its revision
on file watch notifications or manual reload. This prevents reopening a PDF
from reusing an earlier tab's cached bytes. The viewer retains its page and
search state across reloads.

A single click in the explorer opens each PDF in its own persistent tab.
Opening the same path again activates that tab in the current workspace.

The preview canvas has at most 8,388,608 pixels and a 4,096-pixel maximum
edge. At high zoom or display density this can lower the effective pixel
density while keeping the CSS dimensions and reference positions intact.
Horizontal scrolling keeps left-aligned citations and right-margin equation
numbers in view. Dismissing or replacing a preview releases its canvas.

Hovering over an internal link, such as an equation number or citation, for
300 ms opens a preview without navigating. The panel stays open while the
pointer moves into it. Leaving both the link and panel for 180 ms, scrolling
the document, or pressing Escape dismisses the hover preview.

Command-right-click on macOS, or Control-right-click on Windows and Linux,
on a PDF internal link opens a high-DPI scrollable preview of its destination
on the first press (handling both `pointerdown` and `contextmenu`, plus
bounding-box and PDF user-space coordinate fallbacks when `.textLayer.selecting`
is active). Named and explicit PDF destinations (`XYZ`, `FitH`, `FitBH`, `FitR`,
`FitV`, `FitBV`) are resolved without navigating the main viewer, rendered at
column-fit CSS magnification with `devicePixelRatio` supersampling, and framed
around the target equation or section. Popup dimensions (`pdfPreviewWidth`,
`pdfPreviewHeight`) are configurable in Settings → Editor with presets and
custom pixel inputs. The preview supports in-popup zoom and jumping to the
referenced page, and is dismissed by Escape, its close button, or clicking
outside it; its render task is cancelled on dismissal or document reload.
External links and references without PDF link annotations are not resolved.
When a numbered equation link resolves to the first-page `Fit` placeholder
produced by a missing pdfTeX destination, the viewer checks section-qualified
equation names from 0 to 32 and uses the destination only if it is unique.
Unresolved or ambiguous cases report that the destination is unavailable.
