import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import path from "node:path";
import { defineConfig, type PluginOption, type UserConfig } from "vite";
import Inspect from "vite-plugin-inspect";
import { pdfAssets } from "./scripts/pdfAssets.ts";

const host = process.env.TAURI_DEV_HOST;
const rootDir = import.meta.dirname;

// Bundle/treemap analysis is opt-in: `ANALYZE=true pnpm build` emits stats.html.
const analyze = process.env.ANALYZE === "true";

// Module-graph inspector is opt-in via `pnpm dev:inspect`; keeps plain
// `pnpm dev` from paying its transform-tracking overhead on every run.
const inspectGraph = process.env.INSPECT === "true";

function featureChunk(id: string) {
  if (id.includes("/packages/ghostty-core/")) return "ghostty-vt";
  if (!id.includes("node_modules")) return null;

  // Each AI provider SDK in its own chunk so unused providers
  // don't bloat the initial load (lazy-imported in agent.ts).
  if (id.includes("@ai-sdk/anthropic")) return "ai-anthropic";
  if (id.includes("@ai-sdk/google")) return "ai-google";
  if (id.includes("@ai-sdk/openai-compatible"))
    return "ai-openai-compat";
  if (id.includes("@ai-sdk/openai")) return "ai-openai";
  if (id.includes("@ai-sdk/cerebras")) return "ai-cerebras";
  if (id.includes("@ai-sdk/groq")) return "ai-groq";
  if (id.includes("@ai-sdk/xai")) return "ai-xai";
  if (id.includes("@ai-sdk/")) return "ai-sdk-shared";

  // Keep on-demand language packs separate from CodeMirror core (#551).
  {
    const m = id.match(/@codemirror\/lang-([\w-]+)/);
    if (m) return `cm-lang-${m[1]}`;
  }
  {
    const m = id.match(/@codemirror\/legacy-modes\/mode\/([\w-]+)/);
    if (m) return `cm-legacy-${m[1]}`;
  }
  if (id.includes("@replit/codemirror-lang-svelte"))
    return "cm-lang-svelte";
  if (
    id.includes("@codemirror/") ||
    id.includes("@uiw/codemirror") ||
    id.includes("@replit/codemirror")
  )
    return "codemirror";
  if (id.includes("/mermaid/") || id.includes("@streamdown/mermaid"))
    return "markdown-mermaid";
  if (id.includes("/katex/")) return "markdown-katex";
  if (id.includes("@streamdown/math")) return null;
  if (id.includes("/streamdown/") || id.includes("@streamdown/"))
    return "streamdown";
  if (id.includes("@radix-ui/") || id.includes("/radix-ui/"))
    return "radix";

  return null;
}

// https://vite.dev/config/
export default defineConfig(async ({ mode }): Promise<UserConfig> => ({
  plugins: [
    babel({
      presets: [reactCompilerPreset({ target: "19" })],
    }),
    react(),
    tailwindcss(),
    pdfAssets(),
    // Module-graph inspector at /__inspect (who-imports-what, per-plugin
    // transforms). Opt-in via `pnpm dev:inspect`, never in a production build.
    ...(mode === "development" && inspectGraph
      ? [Inspect() as PluginOption]
      : []),
    ...(analyze
      ? [
          (await import("rollup-plugin-visualizer")).visualizer({
            filename: "stats.html",
            template: "treemap",
            gzipSize: true,
            brotliSize: true,
            open: true,
          }) as PluginOption,
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./src"),
      // Shim keeps the ~117 kB CJS protocol package out of the bundle.
      "vscode-languageserver-protocol": path.resolve(
        rootDir,
        "./src/modules/lsp/lib/protocolShim.ts",
      ),
    },
  },
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome120" : "es2022",
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      input: {
        main: path.resolve(rootDir, "index.html"),
        settings: path.resolve(rootDir, "settings.html"),
      },
      // Oxc drops `debugger` by default. These calls return undefined, so
      // marking them pure lets DCE strip them from production builds.
      treeshake: {
        manualPureFunctions: [
          "console.debug",
          "console.info",
          "console.trace",
        ],
      },
      output: {
        codeSplitting: {
          groups: [
            // Claim the shared runtime before feature groups can absorb it
            // and force Mermaid or provider SDKs into both window entries.
            {
              name: "react",
              priority: 3,
              test: /vite\/preload-helper|\/vite\/dist\/|\/node_modules\/(react|react-dom|scheduler|clsx|tailwind-merge|class-variance-authority)\//,
            },
            // Keep common code separate from the first language or provider
            // group that imports it. Otherwise opening any file pulls in CSS,
            // Go and provider-specific code.
            {
              name: "cm-core",
              priority: 2,
              test: /\/node_modules\/@codemirror\/(state|view|autocomplete|commands|language|lint|search)\//,
            },
            {
              name: "ai-core",
              priority: 2,
              test: /\/node_modules\/(ai|@ai-sdk\/(provider|provider-utils|react))\//,
            },
            { name: featureChunk },
          ],
        },
      },
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
