import { readFileSync } from "node:fs";

function startupScripts(entry) {
  const html = readFileSync(
    new URL(`./dist/${entry}.html`, import.meta.url),
    "utf8",
  );
  const paths = new Set();
  const scripts = /<(?:script|link)\b[^>]*?\b(?:src|href)="\/(assets\/[^"]+\.m?js)"/g;
  for (const [, file] of html.matchAll(scripts)) {
    paths.add(`dist/${file}`);
  }
  if (!paths.size) throw new Error(`No startup scripts found for ${entry}`);
  return [...paths];
}

export default [
  {
    name: "main window startup JS (entry and modulepreloads)",
    path: startupScripts("index"),
    limit: "540 KB",
    gzip: true,
  },
  {
    name: "settings window startup JS (entry and modulepreloads)",
    path: startupScripts("settings"),
    limit: "300 KB",
    gzip: true,
  },
  {
    "name": "total client JS",
    "path": [
      "dist/assets/*.js",
      "dist/assets/*.mjs"
    ],
    "limit": "3100 KB",
    "gzip": true
  },
  {
    "name": "client JS excluding on-demand PDF",
    "path": [
      "dist/assets/*.js",
      "!dist/assets/PdfPane-*.js",
      "!dist/assets/pdfSession-*.js",
      "!dist/assets/pdf_viewer-*.js"
    ],
    "limit": "2400 KB",
    "gzip": true
  },
  {
    "name": "client JS excluding on-demand Mermaid and PDF",
    "path": [
      "dist/assets/*.js",
      "!dist/assets/markdown-mermaid-*.js",
      "!dist/assets/PdfPane-*.js",
      "!dist/assets/pdfSession-*.js",
      "!dist/assets/pdf_viewer-*.js"
    ],
    "limit": "1550 KB",
    "gzip": true
  },
  {
    "name": "Mermaid diagram JS (loaded on demand)",
    "path": [
      "dist/assets/markdown-mermaid-*.js"
    ],
    "limit": "850 KB",
    "gzip": true
  },
  {
    "name": "Ghostty primary terminal JS (lazy entry and shared presentation)",
    "path": [
      "dist/assets/useGhosttyTerminalSession-*.js",
      "dist/assets/TerminalFitQueue-*.js",
      "dist/assets/ghostty-vt-*.js"
    ],
    "limit": "56 KB",
    "gzip": true
  },
  {
    "name": "Ghostty WebGL fallback JS (loaded on demand)",
    "path": [
      "dist/assets/WebGlTerminalSurface-*.js",
      "dist/assets/WebGlTerminalRuntime-*.js"
    ],
    "limit": "15 KB",
    "gzip": true
  },
  {
    "name": "Ghostty terminal WASM variants (one loaded per webview)",
    "path": [
      "dist/assets/ghostty-vt-*.wasm"
    ],
    "limit": "450 KB",
    "gzip": true
  },
  {
    "name": "PDF viewer JS and worker (loaded on demand)",
    "path": [
      "dist/assets/PdfPane-*.js",
      "dist/assets/pdfSession-*.js",
      "dist/assets/pdf_viewer-*.js",
      "dist/assets/pdf.worker.min-*.mjs"
    ],
    "limit": "650 KB",
    "gzip": true
  }
];
