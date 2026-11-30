# Caimex One

One desktop app for chat, work and code, on the Caimex Code v2 background service.

Three tabs. **Chat** is for everything that isn't a codebase: questions, research,
writing, images, designs, errands on this Mac. It is just as able as Code (same agent,
same tools); every chat gets a folder of its own under `~/Caimex Work`, so whatever it
makes has somewhere to go. **Code** is work inside a project you pick. A chat can be
moved into a project and becomes a code thread. **Agents** shows the same threads by who
they're with, the way a messaging app lists people.

## What's in it, and where it lives

| Feature | Where | Built on |
|---|---|---|
| Sign-in: a welcome screen while signed out, device code shown to check against the browser, cancel/retry, sign out | first run; sidebar account chip; Settings → Account | the service's `caimex` integration (device flow), `components/sign-in.tsx` |
| Who does the work: Assistant, Planner, Researcher, Analyst, Writer, Ops, your own agents | composer chip | service agents |
| Your agents (profiles, bots: personality, instructions, model, access) | Library → Agents (⌘L) | `agents` in `~/.config/caimex/opencode.jsonc` |
| Agents page: every agent like a contact, its conversations, and a profile with personality, access, connectors and skills per agent | Agents tab | the same config; skills and connectors as that agent's permission rules (`skill` + id, `<server>_*`) |
| Model accounts: Caimex, OpenAI (ChatGPT sign-in), xAI (SuperGrok), Anthropic, Google… | Library → Connections | service integrations |
| Tools (MCP): browser, GitHub, Notion, Linear, Slack, Postgres, any server | Library → Connections | `mcp.servers` in the config, plus runtime add |
| Skills, including ones it learned while working | Library → Skills | `save_skill` in caimex-work |
| Memory: facts about you, its own notes, and per-folder project notes, editable with automatic cap consolidation and off switch. Learned automatically after each message (and methods after long tasks), shown under the reply with Undo | Library → Memory; under each reply | `src/memory.ts`, `src/learn.ts`, `src/recall.ts` in caimex-work |
| Scheduled jobs & Approvals Inbox: recurring/one-off jobs with per-run spend caps, timeouts, hard-deny guardrails, and an Approvals Inbox for held requests | Library → Scheduled; sidebar → Approvals | service automations (top-level `automations`, on by default since 2.4.1), `src/unattended.ts` in caimex-work, `components/approvals.tsx` |
| Agent browser & terminal: embedded CDP browser tabs the agent can drive, plus a live PTY terminal | side panel → Browser / Terminal (⌘J) | `src/main/browser/*`, `@opencode/plugin-browser`, Ghostty web + `/api/pty` |
| Goal: keep working until something is done | `/goal …`, bar above the composer | the service's goal plugin (falls back to the app on 2.2.0) |
| Designs: posters, slides, social posts, rendered live, PNG/PDF export | side panel → Made (⌘J) | `design-studio` skill, `preview://`, Electron printToPDF |
| Image studio: create/edit, styles, 1/2/4, history | image button in a thread | `/api/experimental/generate/image` |
| Voice & dictation: Talk (turn by turn), Live call (realtime, WebRTC), and optional system-wide dictation | mic in the composer (⌘⇧V); Settings → Dictation | caimex-voice plugin, `/api/experimental/voice/session`, `src/main/dictation.ts` |
| Steer or hold messages while it works; access per thread | composer | the service inbox; session permissions |
| Preferences & auto-update: send key, notifications, thinking, defaults, theme, text size, voice, GitHub release auto-updater | Settings (⌘,) | this app, `src/main/updater.ts` |

## Run

### One-time setup, after cloning or pulling

1. **Bun 1.4.4, exactly.** The repo's checks (including the pre-push hook) refuse other versions.
   ```bash
   curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.4"
   ```
   If an older Bun is first on your PATH, put 1.4.4 first (for example
   `export PATH="$HOME/.bun/bin:$PATH"`).
2. **The Caimex service**, installed at `~/.local/bin/caimex` (`caimex --version` to check).
3. **Dependencies**, from the repo root:
   ```bash
   git checkout caimex-one && bun install
   ```
4. **The work plugin** (roles, loop guard, conversation search, code navigation,
   unattended jobs):
   ```bash
   cd packages/caimex-work && bun run build
   ```
5. **Load the plugin in the service.** `~/.config/caimex/opencode.jsonc` should list it:
   `"plugins": ["/path/to/caimex-desktop/packages/caimex-work"]`. Then restart the service
   (this stops any work it is running): `caimex service restart`.

### Every day

```bash
cd packages/caimex-one
bun run dev         # dev window, DevTools on :9344
bun run typecheck
bun run build       # then: bunx electron-vite preview
```

Sign in to Caimex from the bottom of the sidebar.

- Window code (`src/renderer`) reloads live; `src/main` and `src/preload` need `bun run dev`
  restarted; plugin changes need `bun run build` in `packages/caimex-work` and
  `caimex service restart`.

### Which service it runs on

- **Installed service, 2.4.1 or later:** everything works, Scheduled included (automations
  are on by default). Older services don't list its jobs: `caimex upgrade` fixes that.
- **Service built from this repo** (adds the shell sandbox and worktree subagents, not
  released yet). It replaces the background service for
  every Caimex app on the Mac, so do it when nothing is running:
  ```bash
  cd packages/cli && bun run script/build.ts --target=opencode-darwin-arm64 --outdir=dist-mac-arm64
  cd ../caimex-one && CAIMEX_CLI_PATH=../cli/dist-mac-arm64/cli-darwin-arm64/bin/caimex bun run dev
  ```
- **A real app:** after building the service, `bun run package:local` makes an unsigned
  `dist/mac-arm64/Caimex One.app` with its own copy of the service and plugins (see Package).

It starts (or joins) the background service through the installed `caimex` CLI
(`~/.local/bin/caimex`; override with `CAIMEX_CLI_PATH`), so threads are shared with the
CLI and Caimex Code. `CAIMEX_CHAT_ROOT` and `CAIMEX_WORK_ROOT` move the two folders the
app creates, which is how to try it without touching `~/Caimex` and `~/Caimex Work`.

## Layout

| Path | What it holds |
|---|---|
| `src/main` | window, service launcher (`daemon.ts`), folders (`places.ts`), notifications |
| `src/renderer/src/api.ts` | every route and payload shape the app knows; service drift lands here |
| `src/renderer/src/conversations.ts` | live event reducer for transcripts |
| `src/renderer/src/workspace.ts` | all app state and actions; components only read and call it |
| `src/renderer/src/components` | sidebar, start page, thread, transcript, composer, side panel, palette |

## Service contract notes (2.2.0)

Found by driving the app against the live service; each one silently breaks a client
written for 2.1:

- Tool events name the call `id` (was `callID`); text and reasoning are keyed by
  `ordinal` within the step. Reading the old names collapses parallel tool calls into one.
- Questions arrive as `form.created` with the form under `data.form` and no top-level
  `sessionID`; permissions as `permission.asked`. The app treats any such event as a hint
  and re-reads the thread's lists.
- `/api/form` and `/api/permission/request` are scoped to a folder, not global. "Which
  threads are waiting" is asked per thread.
- A failed model call is retried by the service for a long time
  (`session.retry.scheduled`); without showing it, a model that is down looks like one
  that is thinking.
- `/api/session/{id}/diff` covers the newest turn unless given `from`/`to`, and only in
  folders under git.
- `/api/project` answers with a bare array, not `{ data }`.

## Package

The app carries its own copy of the service: the v2 CLI built from this repo
(`packages/cli`), plus `packages/caimex-work` bundled to one file. Never the 1.x line.

```bash
cd packages/cli && bun run script/build.ts --target=opencode-darwin-arm64 --outdir=dist-mac-arm64
cd ../caimex-one && bun run package:local   # unsigned, this Mac: dist/mac-arm64/Caimex One.app
bun run package                             # both architectures, dmg + zip (build the x64 CLI too)
```

Windows and Linux are packaged the same way. Building their CLI here installs every
platform's native packages (~10 GB), so the easy route is a published release's CLI,
downloaded and checked against its `SHA256SUMS`:

```bash
bun run stage --os=win --arch=x64 --cli-release=latest     # or --os=linux; or a tag: v2.2.0
bun run build && bunx electron-builder --win --x64 --config electron-builder.config.ts --publish never
# package:win / package:linux do the same from a local CLI build (dist-win-x64, dist-linux-x64)
```

| | Windows | Linux |
|---|---|---|
| Output | `caimex-one-win-x64.exe` (NSIS, per-user) and `.zip` | `caimex-one-linux-x86_64.AppImage` and `.deb` |
| Daemon | `resources\caimex-cli.exe` | `resources/caimex-cli` |
| Icon | made from `resources/icon.png` | `resources/icon.png`, also set on the window |
| Signing | unsigned (SmartScreen warns once); `CSC_LINK` signs | none |

The NSIS installer and the AppImage need x86 tools: on an Apple Silicon Mac, install
Rosetta first, or build them on Windows/Linux (or CI). The `.zip` and `--dir` builds need
nothing extra.

On Windows and Linux the app has no menu bar (Electron's stock one would take Ctrl+Shift+R
and Ctrl+W), shortcut labels read Ctrl/Alt/Shift/Enter (`src/renderer/src/keys.ts`), and
Settings → Permissions, which is about macOS's privacy panes, is hidden.

On first connect a packaged app adds its `Resources/caimex-work` to
`~/.config/caimex/opencode.jsonc`, unless some copy of caimex-work is already listed.
Signing follows the same environment variables as Caimex Code (see
`electron-builder.config.ts`).

A packaged app joins a service that is already running (`service status`) and starts
its bundled one only when none is, so it never replaces the CLI's or Caimex Code's
service. To try a build against a service of its own anyway:

```bash
export XDG_CONFIG_HOME=/tmp/one/config XDG_DATA_HOME=/tmp/one/data XDG_STATE_HOME=/tmp/one/state XDG_CACHE_HOME=/tmp/one/cache
"dist/mac-arm64/Caimex One.app/Contents/Resources/caimex-cli" service set port 51999
"dist/mac-arm64/Caimex One.app/Contents/MacOS/Caimex One" --remote-debugging-port=9355
```

## Releases

`.github/workflows/release-caimex-one.yml` builds, signs and notarizes the macOS app
(arm64 and x64) when a `one-vX.Y.Z` tag is pushed, or by hand from the Actions tab. Each
release goes to `digiland/caimex-code` as `one-vX.Y.Z`, and its files also replace the
`one-latest` release, which is the app's update feed and the website's download link.
Neither is marked the repo's latest release, so Caimex Code's updater never sees them.
Signing uses the same secrets as Caimex Code (`electron-builder.config.ts`).
`.github/workflows/check-caimex-one.yml` typechecks and builds on every change.

For people installing the app, see [INSTALL.md](./INSTALL.md).

## Not built yet

Windows and Linux releases, app tests beyond the typecheck and build, hosted cloud service sync (see [PLATFORM.md](./PLATFORM.md)).
