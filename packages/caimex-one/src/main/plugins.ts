import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { app } from "electron"
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"

// The work roles (Researcher, Analyst, Writer, Ops) and the ready-made tasks behind "/"
// are a service plugin, packages/caimex-work. A packaged app carries it in Resources and
// tells the service where it is; a dev run points it at the repo's.
//
// The v2 service has no route for this, so it goes in its global config. opencode.jsonc
// is the file it reads as plain v2 (caimex.json is treated as a v1 config and loses the
// key). Edits go through jsonc-parser so comments and formatting survive.

// The v2 service's global config folder. (`caimex-code` is the 1.x CLI's; a plugin
// written there never loads.)
const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const pluginFile = () => join(configDir(), "opencode.jsonc")

// A packaged app's own copies; a dev run uses the repo's (packages/caimex-work, beside
// this app), so memory, learning and the work roles are on from a source run too.
const bundled = () =>
  app.isPackaged
    ? [join(process.resourcesPath, "caimex-work"), join(process.resourcesPath, "caimex-voice")]
    : ["caimex-work", "caimex-voice"]
        .map((name) => join(app.getAppPath(), "..", name))
        .filter((path) => existsSync(join(path, "server.ts")))

// Every copy of a plugin registers the same roles, so one that is already configured,
// from the repo or from another app's bundle, is left to do the job.
const sameplugin = (configured: string, path: string) => {
  const name = path.split("/").at(-1)
  return configured === path || configured.replace(/\/+$/, "").endsWith(`/${name}`)
}

/**
 * Adds the bundled plugins to the service's config unless something already loads them.
 * The service reads the list when it starts, so this belongs before `service start`.
 */
export function ensurePlugins() {
  const wanted = bundled()
  if (!wanted.length) return
  const file = pluginFile()
  const text = existsSync(file) ? readFileSync(file, "utf8") : ""
  const errors: ParseError[] = []
  const value = (text ? parse(text, errors, { allowTrailingComma: true }) : {}) as { plugins?: unknown[] } | undefined
  // A config the person has broken is theirs to fix; don't write over it.
  if (errors.length) return
  const configured = (value?.plugins ?? []).flatMap((item) =>
    typeof item === "string"
      ? [item]
      : item && typeof (item as { package?: unknown }).package === "string"
        ? [(item as { package: string }).package]
        : [],
  )
  const missing = wanted.filter((path) => !configured.some((item) => sameplugin(item, path)))
  if (!missing.length) return
  mkdirSync(configDir(), { recursive: true })
  const base = text.trim() ? text : `{\n  "$schema": "https://opencode.ai/config.json"\n}\n`
  const edits = modify(base, ["plugins"], [...(value?.plugins ?? []), ...missing], {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
  })
  writeFileSync(file, applyEdits(base, edits))
}
