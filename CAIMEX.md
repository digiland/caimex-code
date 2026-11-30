# Caimex Code 2.x: the fork

This branch (`caimex-v2`) is OpenCode's 2.x line (`upstream/dev`, which took over from `upstream/v2` at 2.0.27) with the Caimex gateway
as its provider. It builds both the `caimex` CLI and Caimex Desktop, which share one app
id, `caimex`: one config (`~/.config/caimex`), one sign-in, one session store and one
background service. The 1.x CLI lives on the `caimex` branch.

Changes are kept few and marked `// Caimex:` (older ones `// Caimex Desktop:`) so
upstream merges stay easy.

## Our changes, by file

**Provider**
- `packages/core/src/plugin/provider/caimex.ts` (+ registration in `provider.ts`): the
  gateway provider: device sign-in, key and env methods, model discovery. It is
  activated without a connection, so Caimex is listed (and can be signed in to) first.
  - **Addresses:** the API and device sign-in are `https://api.caimex.ai` (`/v1` for models
    and chat); people approve the sign-in code on `https://caimex.ai/activate`. The gateway
    still advertises `caimex.econetai.co.zw` in `verification_uri`, so that link is rewritten
    (`normalizeLoginUrl`, tests in `core/test/plugin/provider-caimex.test.ts`). The voice
    plugin (`caimex-voice/src/gateway.ts`) uses the same API address.
  - **Model list:** the User-Agent is `caimex-code/<version>`. The gateway needs the
    slash to treat the caller as the CLI (`_is_cli_user_agent` in the gateway's
    `app/gateway/model_access.py`). It then lists only the models an admin enabled
    for the CLI ("CLI access" in the portal), chat and code kinds only. A bare
    `caimex-code` got the whole catalog (56 models against 10).
  - **Sign-in:** discovery runs before sign-in too, so the picker has models. With a
    connection the key is sent and the gateway narrows the list to that key and its
    workspace; a refused key falls back to the signed-out list.
    `OPENCODE_DISABLE_MODELS_FETCH` skips discovery, and core's `test/preload.ts` sets
    it to keep tests offline.
  - **Errors:** a 401 from the gateway (signed out, or a revoked key) is replaced in an
    `http.response` hook with "You're not signed in to Caimex. Run `caimex auth login`… (in the
    desktop app: Settings → Providers)".
  - **Too large:** a 413 (the gateway's front door refuses requests over 10 MB) is replaced
    with "This conversation is too large to send… Run /compact…" instead of nginx's HTML page.
  - **Tool support:** a model the gateway doesn't tag `tools` (`capability_tags`) stays
    out of the picker: every agent request carries tools and the gateway refuses such a
    model. Explicit `tool_call`/`supports_tools` win; no tags at all means capable.
  - **Shared catalog:** every project folder loads its own copy of the plugin; they share
    one catalog per process, and the first waits (≤10s) for it, so a new folder's first
    prompt doesn't fail with "Model unavailable".
  - `cli/src/commands/handlers/models.ts` waits up to 5s for Caimex models on a service
    that has just started.
- `packages/core/src/session/model-request.ts`: images re-sent with the history are capped at
  6 MiB (cut back to 4) instead of upstream's 25 (15), and the newest is never dropped. Every
  turn re-sends the whole history, so a session of screenshots passed the gateway's 10 MB limit.
- `packages/core/src/plugin/provider/opencode.ts`: OpenCode Zen's free tier stays hidden
  (no parked "public" key, every opencode model disabled without one) unless the
  opt-in-only flag `opencode_free_models` is on; then it behaves as upstream (public key,
  only paid models disabled) and reloads when the flag changes. Its tests in
  `test/plugin/provider-opencode.test.ts` assert both.
- **`/opencode-free`** (`packages/tui/src/feature-plugins/system/opencode-free.tsx`) is how
  that flag gets turned on: it warns that these aren't Caimex models, that requests go to
  opencode.ai instead of the gateway, and that Caimex can't guarantee how the data is
  retained, then writes `experimental.opencode_free_models` with `PATCH
  /api/experimental/config`. For that the patch (`schema/src/config.ts`, `core/src/config.ts`)
  takes an `opencode_free_models` field and only edits the fields it is sent. The flag is
  in `ConfigFlag.optInOnly` (so no build or `OPENCODE_FLAGS=all` turns it on) and in
  `ConfigFlag.ui` (so `/api/experimental/flag` reports it). Re-check all four after a merge.
- Core's test environment: `script/test.ts` and `test/preload.test.ts` expect the
  `caimex` config folder.

**Identity**
- `packages/util/src/global.ts`: app id `caimex`. `packages/client/src/service-probe.ts`
  (the service registration path, shared by both clients) and
  `packages/desktop/src/main/service/background-service.ts` follow it.
- `packages/cli/src/services/service-config.ts`: service ports `0xca1e`/`0xca1f`, so a
  Caimex service never contends with an OpenCode one.
- `packages/cli/script/build.ts`: the binary and `OPENCODE_CLI_NAME` are `caimex`.
- CLI and TUI strings (`packages/cli/src`, `packages/tui/src`), the TUI wordmark
  (`tui/src/logo.ts`, wider breakpoints in `component/logo.tsx`), crash reports go to
  our repo.
- Desktop: names, app ids, icons (no Icon Composer `icon.icon`: upstream's is OpenCode's
  artwork, so macOS uses the ICNS on every channel), no URL scheme, the folder-access
  descriptions spelled out in `electron-builder.config.ts` (`packages/desktop`);
  the web wordmark (`packages/ui`, `packages/app/src/new-session`). The updater is off in
  `packages/gui-plugins/src/updater/main.ts` (upstream's would install stock OpenCode).

**Coming from 1.x**
- `packages/cli/src/database-path.ts` `adoptV1Database`, called from `server-process.ts`:
  on first start, copies `~/.local/share/caimex-code/opencode.db` (and its WAL) into the
  new data folder; upstream's migrations then convert it in place (sessions via
  `core/src/database/v1-migration`, credentials via the `import_legacy_credentials`
  migration). A fresh database is bootstrapped without running migrations, which is why
  the database is copied rather than only `auth.json` being read.
- `core/src/database/migration/20260805200742_import_legacy_credentials.ts`: also reads
  `caimex-code/auth.json`.

**Distribution**
- `packages/cli/src/services/updater.ts`: releases come from GitHub
  (`digiland/caimex-code`, latest release) and npm (`caimex`); the curl method runs our
  `install.sh` (version via `CAIMEXCODE_CHANNEL`). Upstream asks opencode.ai's update API
  and Homebrew Core instead; keep ours in every conflict. Tests:
  `packages/cli/test/updater-install.test.ts` (upstream's Homebrew tests are dropped).
- `packages/cli/script/build-caimex.ts` (+ root `build-caimex.sh`): archives named
  `caimex-<target>` exactly as 1.x's, so a 1.x `caimex upgrade` lands on 2.x.
- `install.sh`, `npm/caimex/` (postinstall downloads the release binary and checks
  `SHA256SUMS`), `.github/workflows/release-caimex.yml`. Upstream's workflows are parked
  in `.github/workflows-upstream/` and must not run here. npm publishing uses trusted
  publishing tied to `digiland/caimex-code` + `release-caimex.yml`.

**CLI behaviour**
- `caimex auth login` with no argument signs in to Caimex (others by name).
- `caimex models` asks again for a few seconds when a just-started service answers
  before its provider plugins have loaded.

**Plugins and desktop extras**
- `packages/caimex-work` (work modes, commands, skills, tools) and `packages/caimex-voice`
  (turn-by-turn voice; see its README). The desktop's voice control is
  `packages/app/src/session/composer/voice.tsx`, in the `extraControls` slot of
  `composer/composer.tsx` and `composer/editor/editor.tsx`, filled in
  `session/composer/region.tsx` (upstream edits that `<Composer>` often: keep its props).
- `packages/core/src/plugin/provider/caimex.ts`: image models. The provider also fetches
  `/models?kind=image` and registers them with `type: "image"` and the
  `openai-compatible/images` package, so `/api/experimental/generate/image` and the
  `image_generate` tool work through the gateway with the Caimex sign-in.
  Flux (`DEFAULT_IMAGE_MODEL`, flux-3-image-klein) is the default picture model: it is
  marked newest (`time.released`), since the tool takes the newest image model first. A
  model the gateway lists as `image-edit` also takes `image` input, so the tool can hand
  Flux a picture to change. Caimex One's studio prefers Flux too (`images.tsx`, `pick`).
- `packages/ai/src/protocols/openai-images.ts`: an edit with one picture uploads it as `image`,
  several as `image[]`. The gateway reads only `image` and answers a lone `image[]` with
  "At least one image is required" (checked 2026-11-18), so changing a picture failed;
  OpenAI accepts either. Drop this if the gateway learns `image[]`.
- `packages/caimex-voice`: speech models are discovered, not assumed. The gateway enables only some
  models per client; for Caimex Code it has refused `whisper-1` and `tts-1` (403) while its
  Voxtral transcription models answered 502. The plugin lists `kind=stt`/`tts` with the
  `caimex-code/2` User-Agent, tries the transcription model, then falls back to a chat
  model that hears audio (gemini-3.6-flash measured best), and remembers which one works.
  The same call does dictation styles (clean or exact) and vocabulary. Caimex One's
  dictation (`caimex-one/src/main/dictation.ts`) runs through it; it works inside the app
  only for now (⌥Space or the composer mic). Dictating into other apps is built but off
  (`everywhere` in the app's dictation.json).
- `packages/caimex-work`: memory (`src/memory.ts`: a `memory` tool, two capped stores in
  `~/.config/caimex/memory/`, injected through the session `context` hook, plus a
  save-a-skill nudge after long tasks), the `design-studio` skill, and `designs/*` and
  `images/*` as outputs the work roles may write without asking.
- `packages/caimex-work/src/guard.ts`: a loop guard, after DeepSeek Harness's repeat-tool
  reminder. When the same call (tool, input and result) shows up for the 3rd, 5th and 8th
  time in a session's last 16 calls, a note is added to the result telling the model to
  change approach or finish. It never blocks a call; comparing results keeps polling and
  re-reads after an edit quiet.
- `packages/caimex-work/src/recall.ts`: `search_conversations`, the person's and the model's
  own words from earlier conversations, read-only from the service database (the newest
  `opencode*.db` in the data folder). Untitled threads go by their first message.
- `packages/caimex-work/src/lsp.ts`: `code_navigation` (definition, references, hover,
  diagnostics, document and workspace symbols) through whichever language server is on
  the machine: typescript-language-server/vtsls, pyright/basedpyright/pylsp, gopls,
  rust-analyzer, clangd, sourcekit-lsp. It never downloads one; it says what to install.
- `packages/caimex-work/src/switches.ts`: Settings → Tools. The plugin writes every tool to
  `tools-catalog.json` and removes those named in `tools-off.json` (which the app writes)
  from what the model sees, whatever the thread's access level; it watches the file and
  reloads the tool list.
- Caimex One also has 👍/👎 on replies (kept in the app's data folder, listed in
  Settings → Ratings), a per-reply usage panel, and a turn rail (⌥⌘↑/↓) after DeepSeek
  Harness.
- `packages/caimex-one`: Caimex One, a new desktop app (Electron, Solid) where chat, work
  and code are one list of threads; no upstream code is touched. Its README lists the
  2.2 service contract changes it had to absorb.
- `packages/plugin/src/host.ts`: Bun's ResolveMessage isn't an Error, so a plugin folder
  without optional tui/rpc entries used to fail to load. Worth sending upstream.

## Running

2.x needs Bun 1.4.4:

```bash
export PATH="$HOME/.bun-1.4.4/bin:$PATH"
bun install
bun run --cwd packages/cli dev              # CLI from source (channel "local")
cd packages/desktop && bun run dev          # desktop, isolated local service
./build-caimex.sh --single                  # release archive for this machine
```

A source run uses channel `local`: its own database (`opencode-local.db`) and port, and
no v1 adoption. Plugins are listed in `~/.config/caimex/opencode.jsonc`:

```jsonc
{ "plugins": ["<repo>/packages/caimex-work", "<repo>/packages/caimex-voice"] }
```

## Releasing

Tag `vX.Y.Z` on this branch and push it. The workflow builds every target, creates the
release (archives, `SHA256SUMS`, `install.sh`) and publishes `npm/caimex` at that version.
Both must ship together: the npm package downloads its binary from the release.

The same run builds Caimex Code, the Mac app (`packages/caimex-code-app`), for Apple
silicon and Intel, and attaches `caimex-code-mac-{arm64,x64}.{dmg,zip}` and
`latest-mac.yml` to that release. The app carries a CLI built from the same commit, plus
the work-modes and voice plugins, which it registers on first launch. Installed copies
update themselves from the latest release's `latest-mac.yml`.

Signing needs these repo settings. Without them the app still builds, but unsigned: other
Macs warn before opening it, and it can't update itself.

| Setting | Kind | What |
| --- | --- | --- |
| `APPLE_CERTIFICATE` | secret | Developer ID Application certificate, `.p12`, base64 |
| `APPLE_CERTIFICATE_PASSWORD` | secret | that `.p12`'s password |
| `APPLE_APP_SPECIFIC_PASSWORD` | secret | for notarization |
| `APPLE_ID`, `APPLE_TEAM_ID` | variables | the Apple account that notarizes |

To try the app build without releasing anything, run the workflow by hand with
`desktop_only` checked: the installers come back as a workflow artifact. Locally:

```bash
cd packages/cli    # one CLI per architecture, each in its own folder
bun run script/build.ts --target=opencode-darwin-arm64 --outdir=dist-mac-arm64
bun run script/build.ts --target=opencode-darwin-x64 --outdir=dist-mac-x64 --skip-install
cd ../caimex-code-app
bun run package    # stages the CLI and plugins, then builds unsigned installers in dist/
```

## Syncing with upstream

`git fetch upstream && git merge upstream/dev` onto `caimex-v2`, then the checklist in
[CLAUDE.md](./CLAUDE.md#staying-in-sync-with-upstream). Keep this file's inventory
current as part of every merge.
