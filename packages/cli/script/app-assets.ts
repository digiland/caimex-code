import { $ } from "bun"
import { existsSync } from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { brotliCompress, constants } from "node:zlib"
import { AppArchive } from "../src/app-archive"
import { collectFiles } from "./files"

// Caimex: the web UI is our packages/app (the renderer Caimex Desktop shares), not upstream's Rune Web, which this fork
// doesn't carry. OPENCODE_WEB_DIR still points the build at another prebuilt bundle.
export async function buildAppArchive(channel: string, version: string, options?: { skipBuild?: boolean }) {
  if (options?.skipBuild) return AppArchive.encode([])
  const explicit = process.env.OPENCODE_WEB_DIR?.trim()
  const app = path.resolve(import.meta.dirname, "../../app")
  if (!explicit)
    await $`bun run build`.cwd(app).env({
      ...process.env,
      OPENCODE_CHANNEL: channel,
      VITE_OPENCODE_SERVER_MODE: "origin",
      VITE_OPENCODE_VERSION: version,
    })
  const root = explicit ? path.resolve(explicit) : path.join(app, "dist")
  if (!existsSync(path.join(root, "index.html"))) throw new Error(`Web UI build not found at ${root}`)
  return AppArchive.encode(
    await Promise.all(
      (await collectFiles(root))
        .map((key) => key.replaceAll(path.sep, "/"))
        .filter((key) => !key.endsWith(".br") && !key.endsWith(".map") && key !== "SHA256SUMS")
        .toSorted()
        .map(async (key) => {
          const body = Buffer.from(await Bun.file(path.join(root, key)).arrayBuffer())
          // Independent entries let the server materialize only assets the browser requests.
          return [key, await compress(body, channel)] as const
        }),
    ),
  )
}

function compress(body: Buffer, channel: string) {
  return promisify(brotliCompress)(body, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: channel === "latest" ? 11 : 6,
      [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  })
}
