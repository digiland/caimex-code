#!/usr/bin/env bun
import { $ } from "bun"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// macOS takes the name in the Dock, the app menu and the app switcher from the bundle it
// launched, not from app.setName(). The stock Electron.app says "Electron", so a dev run
// starts from a copy of it named Caimex, the way Caimex Desktop does.
async function prepareBundle() {
  const electron = dirname(fileURLToPath(import.meta.resolve("electron/package.json")))
  const icon = Bun.file(join(import.meta.dirname, "../resources/icon.icns"))

  // A new copy whenever Electron, the icon or this script changes.
  const hash = new Bun.CryptoHasher("sha256")
    .update(electron)
    .update(process.arch)
    .update(await Bun.file(join(electron, "package.json")).text())
    .update(await icon.arrayBuffer())
    .update(await Bun.file(import.meta.filename).text())
    .digest("hex")
    .slice(0, 16)

  const root = join(import.meta.dirname, "../node_modules/.cache/caimex-one-dev", hash)
  const bundle = join(root, "Caimex.app")
  const executable = join(bundle, "Contents/MacOS/Electron")
  if (await Bun.file(join(root, "ready")).exists()) return executable

  await $`mkdir -p ${root}`
  await $`ditto ${join(electron, "dist/Electron.app")} ${bundle}`
  const plist = join(bundle, "Contents/Info.plist")
  for (const key of ["CFBundleName", "CFBundleDisplayName"])
    await $`plutil -replace ${key} -string ${"Caimex"} ${plist}`
  await $`plutil -replace CFBundleIdentifier -string ${"zw.co.econetai.caimex.one.dev"} ${plist}`
  // Its own icon name, rather than overwriting Electron's: LaunchServices caches an
  // app's icon per bundle, and a fresh file name is what makes the Dock look again.
  await Bun.write(join(bundle, "Contents/Resources/Caimex.icns"), icon)
  await $`plutil -replace CFBundleIconFile -string ${"Caimex.icns"} ${plist}`
  // Changing the bundle's resources invalidates Electron's signature.
  await $`codesign --force --deep --sign - ${bundle}`
  await Bun.write(join(root, "ready"), "")
  return executable
}

if (process.platform === "darwin") process.env.ELECTRON_EXEC_PATH = await prepareBundle()

process.exitCode = await Bun.spawn(
  [
    "node",
    fileURLToPath(new URL("../bin/electron-vite.js", import.meta.resolve("electron-vite"))),
    "dev",
    ...process.argv.slice(2),
  ],
  { env: process.env, stdio: ["inherit", "inherit", "inherit"] },
).exited
