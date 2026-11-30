# Installing Caimex One

Caimex One (beta) is the Caimex desktop app for chat, code and your own agents. It runs the
work on your computer and uses your Caimex account for models, web search and voice.
The steps below are for a Mac; Windows has [its own section](#windows).

## What you need

- A Mac with Apple silicon (M1 or later) or an Intel processor, on macOS 12 Monterey or
  later, or a PC with Windows 10 or 11 (64-bit).
- A Caimex account. You can sign in or create one from the app.

Nothing else: the Caimex service that does the work comes inside the app.

## Install

1. Download Caimex One from the Caimex website, or from
   [its release page](https://github.com/digiland/caimex-code/releases/tag/one-latest): pick
   `caimex-one-mac-arm64.dmg` for Apple silicon or `caimex-one-mac-x64.dmg` for Intel.
   Not sure which you have? Apple menu → About This Mac: "Chip: Apple M…" is Apple
   silicon, "Processor: Intel…" is Intel.
2. Open the downloaded `.dmg` and drag **Caimex One** into **Applications**.
3. Open Caimex One from Applications (or Spotlight: ⌘Space, type "Caimex One").
4. Sign in to Caimex when it asks. You can also choose **Not now** and connect another
   model account (OpenAI, Anthropic, Google and others) under Library → Connections.

### If macOS won't open it

If macOS says Caimex One "can't be opened" or "can't be checked for malicious
software", open **System Settings → Privacy & Security**, scroll to the message about
Caimex One and click **Open Anyway**, then confirm. You only need to do this once.

## Windows

Caimex One for Windows is a beta for Windows 10 and 11 (64-bit, x64).

1. Download `caimex-one-win-x64.exe` from the Caimex website or
   [the release page](https://github.com/digiland/caimex-code/releases/tag/one-latest).
2. Run it. The installer sets Caimex One up for your user only (no administrator
   prompt) and lets you choose the folder.
3. The beta isn't signed yet, so Windows SmartScreen may say it "protected your PC".
   Click **More info**, then **Run anyway**. You only need to do this once.
4. Open Caimex One from the Start menu and sign in.

Two things work only on a Mac for now: dictating into other apps (dictation inside
Caimex One works everywhere), and keeping task secrets in the system keychain (on
Windows they're kept in a file only your user can read). To uninstall, use
Settings → Apps → Installed apps → Caimex One → Uninstall.

## First steps

- **Chat**: ask a question or hand over a task. Each chat gets its own folder, where
  whatever it makes (reports, images, designs, videos) is kept.
- **Code**: pick a project folder and describe a change.
- **Agents**: talk to a specialist, or make your own with its own personality, skills
  and model.
- **Library** (⌘L): everything your threads made, your projects, automations,
  connections, skills and memory.

## Updates

Caimex One checks for updates on its own and downloads them in the background. When
one is ready, the sidebar offers **Restart** to finish installing it; otherwise it
installs the next time you quit.

## If you also use the Caimex command line or Caimex Code

They share one background service and the same threads. Caimex One joins the service
that is already running rather than starting another. If the status bar says
**Update the Caimex service**, the running service is older than this app needs: run
`caimex upgrade` in Terminal, then restart Caimex One.

## Uninstall

1. Quit Caimex One (⌘Q).
2. Drag **Caimex One** from Applications to the Trash.

Your threads and settings stay in `~/.config/caimex` and `~/.local/share/caimex`, shared
with the Caimex command line. Delete those folders too only if you want everything gone,
including the command line's history. Secrets you saved for tasks are in Keychain
Access under `caimex-secrets`.

## Getting help

If something goes wrong, the app's error message says what happened. Settings → About
shows the versions of the app and the service; include them when you report a problem.
