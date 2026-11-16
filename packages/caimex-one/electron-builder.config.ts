// Packaging for Caimex One (macOS). Run `bun run stage` first: it puts the daemon and
// the bundled plugins in resources/ (see scripts/stage.ts).
//
// Signing follows the environment, so the same config serves a release and a local try:
//   CSC_LINK + CSC_KEY_PASSWORD        a Developer ID certificate (base64 .p12): signed,
//                                      hardened runtime
//   APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID
//                                      also notarized, so it opens on any Mac
//   neither                            unsigned, for this Mac only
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
  artifactName: "caimex-one-mac-${arch}.${ext}",
  directories: { output: "dist", buildResources: "resources" },
  files: ["out/**/*", "package.json", "!**/node_modules/**"],
  extraResources: [
    // One per architecture; ${arch} picks the one matching the build.
    { from: "resources/caimex-cli-${arch}", to: "caimex-cli" },
    { from: "resources/plugins", to: "." },
  ],
  // No updater yet, so nothing is published from here.
  publish: null,
  afterPack: async (context) => {
    const resources = context.packager.getResourcesDir(context.appOutDir)
    for (const file of ["caimex-cli", "caimex-work/server.js", "caimex-voice/server.js"]) {
      const info = await stat(path.join(resources, file)).catch(() => undefined)
      if (!info?.isFile() || info.size === 0)
        throw new Error(`Packaged app is missing ${file}; run \`bun run stage\` first.`)
    }
  },
  mac: {
    category: "public.app-category.productivity",
    icon: "resources/icon.icns",
    target: ["dmg", "zip"],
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
  npmRebuild: false,
}

export default config
