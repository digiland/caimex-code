// Packaging for Caimex One on macOS, Windows and Linux. Run `bun run stage --os=<os>`
// first: it puts that platform's daemon and the bundled plugins in resources/ (see
// scripts/stage.ts).
//
// macOS signing follows the environment, so the same config serves a release and a local try:
//   CSC_LINK + CSC_KEY_PASSWORD        a Developer ID certificate (base64 .p12): signed,
//                                      hardened runtime
//   APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
//                                      also notarized, so it opens on any Mac
//   neither                            unsigned, for this Mac only
// Windows builds are unsigned for now (SmartScreen warns on first run); give CSC_LINK a
// Windows code-signing certificate to sign them. Linux packages aren't signed.
import { execFileSync } from "node:child_process"
import { stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import type { CustomMacSignOptions } from "app-builder-lib"
import type { Configuration } from "electron-builder"

const packageDir = path.dirname(fileURLToPath(import.meta.url))

const signed = !!(process.env.CSC_LINK || process.env.CSC_NAME)
const notarized =
  signed && !!(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD && process.env.APPLE_TEAM_ID)

// The daemon is a Bun executable: it needs JIT and loads native libraries that Apple
// didn't sign, which Electron and its helpers don't.
function macSignOptions(options: CustomMacSignOptions): CustomMacSignOptions {
  return {
    ...options,
    optionsForFile: (file) => {
      const defaults = options.optionsForFile?.(file)
      if (file !== path.join(options.app, "Contents/Resources/caimex-cli")) return defaults ?? {}
      return { ...defaults, entitlements: path.join(packageDir, "resources/entitlements.cli.plist") }
    },
  }
}

const config: Configuration = {
  appId: "zw.co.econetai.caimex.one",
  productName: "Caimex One",
  // caimex-one-mac-arm64.dmg, caimex-one-win-x64.exe, caimex-one-linux-x86_64.AppImage…
  artifactName: "caimex-one-${os}-${arch}.${ext}",
  directories: { output: "dist", buildResources: "resources" },
  files: ["out/**/*", "package.json", "!**/node_modules/**"],
  // The daemon, one per platform and architecture (${os} and ${arch} pick the one
  // matching the build), and the plugins every platform shares.
  extraResources: [{ from: "resources/plugins", to: "." }],
  // Its own feed: the `one-latest` release in digiland/caimex-code, which every Caimex
  // One release replaces (release-caimex-one.yml). Caimex Code's updater reads the repo's
  // *latest* release, and One's releases are never marked latest, so neither app can
  // see the other's update (a 0.x One would take Code's 2.x as newer). The address is
  // baked into every installed copy, so it must not change once a build ships.
  publish: { provider: "generic", url: "https://github.com/digiland/caimex-code/releases/download/one-latest" },
  afterPack: async (context) => {
    const resources = context.packager.getResourcesDir(context.appOutDir)
    const cli = context.electronPlatformName === "win32" ? "caimex-cli.exe" : "caimex-cli"
    for (const file of [cli, "caimex-work/server.js", "caimex-voice/server.js"]) {
      const info = await stat(path.join(resources, file)).catch(() => undefined)
      if (!info?.isFile() || info.size === 0)
        throw new Error(`Packaged app is missing ${file}; run \`bun run stage\` first.`)
    }
    // Unsigned, Electron's framework keeps the signature it shipped with while the app
    // binary is relinked with the hardened-runtime flag, and macOS then refuses to load
    // the framework ("different Team IDs"): the app doesn't open at all. Signing the whole
    // bundle ad hoc, without the hardened runtime, gives every part the same (no-team)
    // signature, so it opens after the Privacy & Security "Open Anyway" step.
    if (context.electronPlatformName === "darwin" && !signed) {
      const bundle = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
      execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "inherit" })
    }
  },
  mac: {
    category: "public.app-category.productivity",
    icon: "resources/icon.icns",
    target: ["dmg", "zip"],
    extraResources: [{ from: "resources/caimex-cli-mac-${arch}", to: "caimex-cli" }],
    extendInfo: {
      NSMicrophoneUsageDescription:
        "Caimex One listens while you dictate or while voice is on, so you can type by speaking, talk to a thread or take a live call.",
      // Dictation types into the app you were in by pasting there (System Events).
      NSAppleEventsUsageDescription:
        "Caimex One pastes what you dictate into the app you're typing in.",
    },
    ...(signed
      ? {
          hardenedRuntime: true,
          gatekeeperAssess: false,
          entitlements: "resources/entitlements.plist",
          entitlementsInherit: "resources/entitlements.plist",
          sign: async (options) => {
            const { sign } = await import("app-builder-lib/out/codeSign/macCodeSign")
            await sign(macSignOptions(options))
          },
          notarize: notarized,
        }
      : { identity: null }),
  },
  dmg: { title: "Caimex One" },
  win: {
    // electron-builder makes the .ico from the 1024px PNG.
    icon: "resources/icon.png",
    target: ["nsis", "zip"],
    extraResources: [{ from: "resources/caimex-cli-win-${arch}.exe", to: "caimex-cli.exe" }],
  },
  // A per-user install by default (no admin prompt), with the choice of folder offered.
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: "Caimex One",
    uninstallDisplayName: "Caimex One",
    // electron-builder's own template trips NSIS warning 6010 (an install-progress
    // function this layout never calls), and warnings fail the build by default.
    warningsAsErrors: false,
  },
  linux: {
    icon: "resources/icon.png",
    target: ["AppImage", "deb"],
    category: "Office",
    maintainer: "Econet AI",
    synopsis: "Chat, work and code in one desktop app",
    executableName: "caimex-one",
    desktop: { entry: { StartupWMClass: "Caimex One" } },
    extraResources: [
      { from: "resources/caimex-cli-linux-${arch}", to: "caimex-cli" },
      // The window icon (main/index.ts): Linux takes it from the window, not the package.
      { from: "resources/icon.png", to: "icon.png" },
    ],
  },
  npmRebuild: false,
}

export default config
