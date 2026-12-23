# Startup and workspace performance

## What loads on startup

Run `pnpm build` followed by `pnpm size`. The main and settings windows
have separate gzip budgets of 540 kB and 300 kB. Each includes the entry
script and the JavaScript preloads in the corresponding HTML file, counted
once per window. Whole-client and lazy feature budgets are checked separately.
`pnpm analyze:eager` checks the source import graph.

Keep shared runtime helpers out of feature-specific chunks. A shared
dependency bundled with a large optional feature can cause the browser to
preload that entire feature. Check the built HTML after changing chunk rules.
Mounting an empty lazy React stack can also start a download even when the
module is missing from the HTML.

- A terminal-only window defers the editor, PDF viewer, chat UI and AI SDK.
- Opening a PDF uses its asset URL directly. A text editor starts language
  loading on demand and shares pending loads across tabs.
- Opening chat starts session storage and the agent bridge. The bridge stays
  alive for background work. Hidden input controls skip Git and shell queries.

## Local comparison

The baseline is the PDF feature branch at `3d8d974`. Measurements below use
the same Apple M2 machine, lockfile and production frontend build settings.
Compressed sizes sum the individual files at gzip level 9.

| JavaScript | Baseline | Optimized |
| --- | ---: | ---: |
| Main entry and preloads | 1,438,184 B | 482,040 B |
| Settings entry and preloads | 1,212,933 B | 257,436 B |
| All client scripts, including lazy chunks | 2,964,796 B | 2,961,509 B |

The main benefit is less work before first use. The total packaged JavaScript
changes very little. These figures exclude fonts, CSS, WASM and native code.

For a browser smoke test, serve both builds locally without HTTP caching.
Alternate builds for nine runs each, using a fresh browser context, an empty
workspace and mocked Tauri calls with a configured provider. Observe when
React replaces the terminal placeholder in the root element. Median times
from navigation were 272.6 to 91.5 ms in Chromium and 290 to 123 ms in WebKit.
This isolates frontend mounting. It excludes native app launch, real keychain
access, shell startup and time to the first interactive prompt.

## File search

The native comparison used development builds with debug symbols disabled.
Each process ran nine queries on a warm local filesystem. Times are medians.
Peak resident memory was measured over the process with `/usr/bin/time -l`.

Use four directories with 10,000 files each, named
`reference-paper-chapter-N.txt` with unique sequential numbers. Each file
contains `Read this line.` followed by a newline. Search all four directories
for the filename query `paper` with a 200-result limit. For content search
use the unmatched expression `absent` in one directory.

| Operation | Baseline | Optimized |
| --- | ---: | ---: |
| Filename search, peak RSS | 43.5 MB | 12.5 MB |
| Content search, peak RSS | 114.1 MB | 12.8 MB |
| Content search time | 90.7 ms | 83.3 ms |

The filename search retains only the highest-ranked results. Content search
shares one directory iterator among at most four workers. Each worker claims
up to eight paths at a time and scans files outside the lock. The iterator
still respects ignore files. Cancellation stops the next batch and skips
outstanding paths. These measurements describe the test process, and vary
with storage, file sizes, cache state and system load.

The blocking pool keeps file I/O off the UI thread. Dispatch adds a small
cost for short reads. In the local test the time to read a 1 KiB text file
rose from 14 to 29 microseconds. The time to reject a 10 MiB binary with a
NUL in its header fell from 886 to 30 microseconds. The binary check reads at
most 8 KiB before allocating a text buffer.
