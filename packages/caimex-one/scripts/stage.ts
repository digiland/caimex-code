#!/usr/bin/env bun
// Stages what a packaged Caimex One carries besides its own code, under resources/:
//
//   caimex-cli-<os>-<arch>[.exe]       the daemon (the v2 CLI), one per platform and
//                                      architecture; electron-builder picks the one
//                                      matching each build (electron-builder.config.ts)
//   plugins/caimex-work, caimex-voice  the work roles, memory and skills, and voice; each
//                                      bundled to one file in a folder the daemon loads
//
// --os=mac|win|linux picks the platform (default: this machine's); --arch=arm64,x64 the
// architectures (default: both on mac, x64 elsewhere). The CLI binaries come from
// packages/cli builds, one --outdir per target (build.ts reads the target from
// OPENCODE_TARGET; without it, it builds every platform), for example:
//   OPENCODE_TARGET=darwin-arm64  bun run script/build.ts --outdir=dist-mac-arm64
//   OPENCODE_TARGET=windows-x64   bun run script/build.ts --outdir=dist-win-x64
//   OPENCODE_TARGET=linux-x64     bun run script/build.ts --outdir=dist-linux-x64
// or from --cli-<arch>=<file>, or from a published release with --cli-release=<tag|latest>:
// the release's archive for that platform (the names install.sh uses), checked against
// its SHA256SUMS. A release is the easy way to package for another OS: building the CLI
// for one installs every platform's native packages, which needs ~10 GB to spare.
import { $ } from "bun"
import { createHash } from "node:crypto"
import { chmod, copyFile, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const app = path.resolve(import.meta.dirname, "..")
const packages = path.resolve(app, "..")
const resources = path.join(app, "resources")
const flag = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)

// electron-builder's names for the platforms (its ${os}), and the CLI build's.
type Os = "mac" | "win" | "linux"
const HOST: Record<string, Os> = { darwin: "mac", win32: "win", linux: "linux" }
const CLI_OS: Record<Os, string> = { mac: "darwin", win: "windows", linux: "linux" }
const os = (flag("os") ?? HOST[process.platform]) as Os
if (!(os in CLI_OS)) throw new Error(`--os must be mac, win or linux, not ${os}`)
const exe = os === "win" ? ".exe" : ""

const RELEASES = "https://github.com/digiland/caimex-code/releases"

// The CLI for one platform from a published release: download, verify, extract.
async function fromRelease(tag: string, arch: string) {
  const base = tag === "latest" ? `${RELEASES}/latest/download` : `${RELEASES}/download/${tag}`
  const archive = `caimex-${CLI_OS[os]}-${arch}.${os === "linux" ? "tar.gz" : "zip"}`
  const get = async (url: string) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${url}: ${response.status} ${response.statusText}`)
    return Buffer.from(await response.arrayBuffer())
  }
  const sums = (await get(`${base}/SHA256SUMS`)).toString("utf8")
  const expected = sums
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, name]) => name?.replace(/^\*/, "") === archive)?.[0]
  if (!expected) throw new Error(`${archive} is not in the ${tag} release's SHA256SUMS`)
  console.log(`downloading ${archive} (${tag})`)
  const data = await get(`${base}/${archive}`)
  const actual = createHash("sha256").update(data).digest("hex")
  if (actual !== expected) throw new Error(`${archive}: checksum mismatch (expected ${expected}, got ${actual})`)
  const dir = await mkdtemp(path.join(tmpdir(), "caimex-cli-"))
  await writeFile(path.join(dir, archive), data)
  // bsdtar (macOS, Windows 10+) reads zip as well as tar.gz.
  await $`tar -xf ${archive}`.cwd(dir).quiet()
  const binary = path.join(dir, `caimex${exe}`)
  if (!existsSync(binary)) throw new Error(`${archive} has no caimex${exe} at its top level`)
  return { binary, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

const arches = (flag("arch") ?? (os === "mac" ? "arm64,x64" : "x64")).split(",").filter(Boolean)
for (const arch of arches) {
  const target = `opencode-${CLI_OS[os]}-${arch}`
  const release = flag("cli-release") && !flag(`cli-${arch}`) ? await fromRelease(flag("cli-release")!, arch) : undefined
  const source =
    release?.binary ??
    flag(`cli-${arch}`) ??
    path.join(packages, "cli", `dist-${os}-${arch}`, `cli-${CLI_OS[os]}-${arch}`, "bin", `caimex${exe}`)
  if (!existsSync(source))
    throw new Error(
      `No caimex CLI for ${os}-${arch} at ${source}. Build it in packages/cli with ` +
        `\`OPENCODE_TARGET=${target.replace(/^opencode-/, "")} bun run script/build.ts --outdir=dist-${os}-${arch}\`, or pass --cli-${arch}=<file> or --cli-release=latest.`,
    )
  const dest = path.join(resources, `caimex-cli-${os}-${arch}${exe}`)
  await copyFile(source, dest)
  await chmod(dest, 0o755)
  console.log(`staged ${path.relative(app, dest)} from ${release ? `release ${flag("cli-release")}` : source}`)
  await release?.cleanup()
}

// A plugin folder resolves its `server` entry (and `rpc`, if any); the bundles keep the
// layout their code expects (caimex-work finds skills/ beside dist/).
const plugins = path.join(resources, "plugins")
await rm(plugins, { recursive: true, force: true })

const work = path.join(plugins, "caimex-work")
await $`bun run build`.cwd(path.join(packages, "caimex-work"))
await mkdir(path.join(work, "dist"), { recursive: true })
await copyFile(path.join(packages, "caimex-work", "dist", "index.js"), path.join(work, "dist", "index.js"))
await cp(path.join(packages, "caimex-work", "skills"), path.join(work, "skills"), { recursive: true })
await writeFile(path.join(work, "server.js"), 'export { default } from "./dist/index.js"\n')

const voice = path.join(plugins, "caimex-voice")
await $`bun build server.ts --target bun --outfile ${path.join(voice, "dist", "index.js")}`.cwd(
  path.join(packages, "caimex-voice"),
)
await $`bun build rpc.ts --target bun --outfile ${path.join(voice, "dist", "rpc.js")}`.cwd(
  path.join(packages, "caimex-voice"),
)
await writeFile(path.join(voice, "server.js"), 'export { default } from "./dist/index.js"\n')
await writeFile(path.join(voice, "rpc.js"), 'export * from "./dist/rpc.js"\n')

console.log(`staged plugins in ${path.relative(app, plugins)}`)
