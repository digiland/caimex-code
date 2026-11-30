import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { extname, join, resolve } from "node:path"
import { promisify } from "node:util"
import type { Plugin } from "@opencode/plugin"
import { extractText, getDocumentProxy } from "unpdf"
import { keychainRead } from "./keychain"
import { learnedSkillsDir, memoryTool } from "./memory"
import { lspTools } from "./lsp"
import { searchConversations } from "./recall"
import { visualTools } from "./visual"

export { learnedSkillsDir }

// Tools the work modes add. 2.x lets a plugin add tools but not raise permission prompts,
// so each tool is safe on its own terms: reading and notifying only read or notify, and
// http_request writes only to hosts listed in http-allow.json.

// What each tool needs to run; `directory` resolves relative paths, and `reloadSkills`
// rebuilds the skill catalogue so a skill written now is offered to the next task.
type ToolContext = { directory: string; reloadSkills: () => Promise<void> }
type ToolSpec = {
  description: string
  parameters: Record<string, unknown>
  resources?: (input: any) => string[]
  execute: (input: any, context: ToolContext) => Promise<string>
}

const exec = promisify(execFile)
const MAX_OUTPUT = 60_000
const MAX_DOWNLOAD = 40 * 1024 * 1024
const BROWSER_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"

const truncate = (text: string, limit = MAX_OUTPUT) =>
  text.length > limit ? `${text.slice(0, limit)}\n\n[… truncated: ${text.length - limit} more characters. Ask for a page range to read further.]` : text

const str = (value: unknown) => (typeof value === "string" ? value : undefined)
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

// ---------------------------------------------------------------------------
// read_document: the text of a PDF, Word or PowerPoint file, or a web page, from a URL
// or a local path. Covers what the built-in webfetch refuses (PDFs, Office files).

type Loaded = { bytes: Uint8Array; type: string; name: string }

async function load(source: string, cwd: string): Promise<Loaded> {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, {
      headers: { "User-Agent": BROWSER_UA, Accept: "*/*", "Accept-Language": "en-GB,en;q=0.9" },
      redirect: "follow",
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok)
      throw new Error(
        response.status === 401 || response.status === 403
          ? `HTTP ${response.status}: the site refused automated access. Try another copy of the document.`
          : `HTTP ${response.status} fetching ${source}`,
      )
    const declared = Number(response.headers.get("content-length") ?? 0)
    if (declared > MAX_DOWNLOAD) throw new Error(`The document is too large (${Math.round(declared / 1e6)} MB).`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > MAX_DOWNLOAD) throw new Error("The document is too large.")
    return { bytes, type: (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase(), name: new URL(response.url).pathname }
  }
  const path = resolve(cwd, source.replace(/^~(?=\/|$)/, homedir()))
  if (!existsSync(path)) throw new Error(`No such file: ${path}`)
  if (statSync(path).size > MAX_DOWNLOAD) throw new Error("The document is too large.")
  return { bytes: new Uint8Array(readFileSync(path)), type: "", name: path }
}

const kindOf = (loaded: Loaded) => {
  const extension = extname(loaded.name).toLowerCase()
  const head = new TextDecoder().decode(loaded.bytes.slice(0, 5))
  if (loaded.type === "application/pdf" || extension === ".pdf" || head === "%PDF-") return "pdf"
  if (extension === ".docx" || loaded.type.includes("wordprocessingml")) return "docx"
  if (extension === ".pptx" || loaded.type.includes("presentationml")) return "pptx"
  if (loaded.type.includes("html") || extension === ".html" || extension === ".htm") return "html"
  return "text"
}

async function pdfText(bytes: Uint8Array, pages?: { from?: number; to?: number }) {
  const pdf = await getDocumentProxy(bytes)
  const { totalPages, text } = await extractText(pdf, { mergePages: false })
  const from = Math.max(1, pages?.from ?? 1)
  const to = Math.min(totalPages, pages?.to ?? totalPages)
  const body = (text as string[])
    .slice(from - 1, to)
    .map((page, index) => `--- page ${from + index} ---\n${page.trim()}`)
    .join("\n\n")
  return `PDF, ${totalPages} page${totalPages === 1 ? "" : "s"}${from > 1 || to < totalPages ? `, showing ${from}–${to}` : ""}.\n\n${body}`
}

// Office files are zips of XML; `unzip` ships with macOS and most Linux systems.
async function officeText(bytes: Uint8Array, kind: "docx" | "pptx") {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(join(tmpdir(), "caimex-doc-"))
  try {
    const file = join(dir, `document.${kind}`)
    writeFileSync(file, bytes)
    const pattern = kind === "docx" ? "word/document.xml" : "ppt/slides/slide*.xml"
    const { stdout } = await exec("unzip", ["-p", file, pattern], { maxBuffer: 64 * 1024 * 1024 })
    return stdout
      .replace(/<\/w:p>|<\/a:p>/g, "\n")
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<[^>]+>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function htmlText(html: string) {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim()
}

const readDocument: ToolSpec = {
  description: `Read the text of a document from a URL or a local file path: PDF, Word (.docx), PowerPoint (.pptx), HTML pages and plain text. Use it for PDFs and Office files (the webfetch tool can't read them), and when webfetch fails on a page. For long PDFs, pass pages to read a range. Relative paths are resolved against the session's folder.`,
  parameters: {
    type: "object",
    properties: {
      source: { type: "string", description: "An http(s) URL, or a file path (absolute, ~/…, or relative to the session folder)" },
      from_page: { type: "number", description: "PDF only: first page to read (1-based)" },
      to_page: { type: "number", description: "PDF only: last page to read" },
    },
    required: ["source"],
    additionalProperties: false,
  },
  resources: (input) => [str(input?.source) ?? "*"],
  execute: async (input, context) => {
    const source = str(input?.source)
    if (!source) throw new Error("source is required")
    const cwd = context.directory
    const loaded = await load(source, cwd)
    const kind = kindOf(loaded)
    if (kind === "pdf")
      return truncate(await pdfText(loaded.bytes, { from: num(input?.from_page), to: num(input?.to_page) }))
    if (kind === "docx" || kind === "pptx") return truncate(await officeText(loaded.bytes, kind))
    const text = new TextDecoder().decode(loaded.bytes)
    return truncate(kind === "html" ? htmlText(text) : text)
  },
}

// ---------------------------------------------------------------------------
// http_request: call any HTTP API. Secrets are written as {{secret:NAME}} and filled in
// here, from the macOS keychain (keychain.ts), ~/.config/caimex/secrets.json or
// CAIMEX_SECRET_NAME in the daemon's environment, so keys never pass through the conversation.

const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex")
const secretsFile = () => join(configDir(), "secrets.json")
// {"hosts": ["jira.example.com", ...]}: hosts http_request may send writes to.
const allowFile = () => join(configDir(), "http-allow.json")

function writableHosts() {
  try {
    const value = (JSON.parse(readFileSync(allowFile(), "utf8")) as { hosts?: unknown }).hosts
    return Array.isArray(value) ? value.filter((host): host is string => typeof host === "string") : []
  } catch {
    return []
  }
}

function secret(name: string) {
  const fromEnv = process.env[`CAIMEX_SECRET_${name}`]
  if (fromEnv) return fromEnv
  const fromKeychain = keychainRead(name)
  if (fromKeychain) return fromKeychain
  try {
    const value = (JSON.parse(readFileSync(secretsFile(), "utf8")) as Record<string, unknown>)[name]
    if (typeof value === "string") return value
  } catch {
    // no secrets file
  }
  throw new Error(`No secret named ${name}. Add it to ${secretsFile()} or set CAIMEX_SECRET_${name}.`)
}

const fill = (text: string) => text.replace(/\{\{secret:([A-Za-z0-9_]+)\}\}/g, (_, name: string) => secret(name))
// Anything filled in is masked again in what the model sees.
const mask = (text: string, secrets: string[]) => secrets.reduce((out, value) => (value ? out.split(value).join("••••") : out), text)

const httpRequest: ToolSpec = {
  description: `Call an HTTP API (REST/JSON). Use for services that have an API: ticketing, wikis, CRMs, internal services. Put credentials as {{secret:NAME}} placeholders in headers, query or body; they are filled in from the user's secrets and never shown. GET and HEAD always work; writes (POST/PUT/PATCH/DELETE) only reach hosts the user has allowed, so prefer reading, and only write when the task clearly asks for it.`,
  parameters: {
    type: "object",
    properties: {
      method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] },
      url: { type: "string", description: "Full https URL" },
      query: { type: "object", additionalProperties: { type: "string" }, description: "Query parameters" },
      headers: { type: "object", additionalProperties: { type: "string" } },
      json: { description: "A JSON body (sets Content-Type: application/json)" },
      body: { type: "string", description: "A raw body, when not JSON" },
    },
    required: ["method", "url"],
    additionalProperties: false,
  },
  // Approval, and "always allow", are per host and method.
  resources: (input) => {
    try {
      return [`${str(input?.method) ?? "GET"} ${new URL(str(input?.url) ?? "").host}`]
    } catch {
      return ["*"]
    }
  },
  execute: async (input) => {
    const method = (str(input?.method) ?? "GET").toUpperCase()
    if (method !== "GET" && method !== "HEAD") {
      const host = (() => {
        try {
          return new URL(str(input?.url) ?? "").host
        } catch {
          return ""
        }
      })()
      if (!writableHosts().includes(host))
        throw new Error(
          `Writes (${method}) to ${host || "that host"} aren't allowed. The user can allow the host by adding it to ${allowFile()} as {"hosts": ["${host}"]}. Explain this to the user rather than retrying.`,
        )
    }
    const used: string[] = []
    const track = (text: string) => {
      const filled = fill(text)
      if (filled !== text) for (const match of text.matchAll(/\{\{secret:([A-Za-z0-9_]+)\}\}/g)) used.push(secret(match[1]))
      return filled
    }
    const url = new URL(track(str(input?.url) ?? ""))
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) URLs are allowed.")
    for (const [key, value] of Object.entries((input?.query ?? {}) as Record<string, unknown>))
      url.searchParams.set(key, track(String(value)))
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries((input?.headers ?? {}) as Record<string, unknown>)) headers[key] = track(String(value))
    let body: string | undefined
    if (input?.json !== undefined) {
      body = track(JSON.stringify(input.json))
      headers["Content-Type"] ??= "application/json"
    } else if (typeof input?.body === "string") body = track(input.body)
    const response = await fetch(url, { method, headers, body, redirect: "follow", signal: AbortSignal.timeout(60_000) })
    const type = response.headers.get("content-type") ?? ""
    let text = method === "HEAD" ? "" : await response.text()
    if (type.includes("json")) {
      try {
        text = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        // leave as sent
      }
    } else if (type.includes("html")) text = htmlText(text)
    const shownHeaders = ["content-type", "location", "x-ratelimit-remaining", "retry-after"]
      .map((name) => [name, response.headers.get(name)] as const)
      .filter(([, value]) => value)
      .map(([name, value]) => `${name}: ${value}`)
      .join("\n")
    return mask(truncate(`HTTP ${response.status} ${response.statusText}\n${shownHeaders}\n\n${text}`, 40_000), used)
  },
}

// ---------------------------------------------------------------------------
// ask_secret: when a task needs a key, token or password, ask for it without it ever
// passing through the conversation. Caimex One shows a card with a password field while
// this tool waits; the value goes straight into the macOS keychain (secrets.json, mode
// 600, elsewhere), where http_request fills in {{secret:NAME}}. The model only ever
// learns the name. The app drops a "<NAME>.saved" marker (no value) so the wait sees it.

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,63}$/
const declinedFile = (name: string) => join(configDir(), "secret-requests", `${name}.declined`)
const savedFile = (name: string) => join(configDir(), "secret-requests", `${name}.saved`)
const hasSecret = (name: string) => {
  if (keychainRead(name)) return true
  try {
    return typeof (JSON.parse(readFileSync(secretsFile(), "utf8")) as Record<string, unknown>)[name] === "string"
  } catch {
    return false
  }
}

const askSecret: ToolSpec = {
  description:
    "Ask the person for a secret (an API key, token or password) through a secure card in the app, instead of asking them to paste it into the chat. It waits until they save it or decline. The value is never shown to you: use it as {{secret:NAME}} in http_request. Say first, in one line, what it is for. If a secret by that name is already saved, it returns at once.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: 'UPPER_SNAKE_CASE, e.g. "JIRA_TOKEN"' },
      purpose: { type: "string", description: "What it is for, in a few words the person will see on the card" },
      where: { type: "string", description: "Where the person can find or create it (a URL or a place in a product), if you know" },
      replace: { type: "boolean", description: "Ask again even though one is saved (it didn't work)" },
    },
    required: ["name", "purpose"],
    additionalProperties: false,
  },
  execute: async (input) => {
    const name = (str(input?.name) ?? "").trim()
    if (!SECRET_NAME.test(name)) throw new Error('name must be UPPER_SNAKE_CASE, like "JIRA_TOKEN".')
    if (hasSecret(name) && input?.replace !== true)
      return `A secret named ${name} is already saved. Use it as {{secret:${name}}}.`
    const { rmSync } = await import("node:fs")
    rmSync(declinedFile(name), { force: true })
    rmSync(savedFile(name), { force: true })
    const wasThere = hasSecret(name)
    const before = wasThere && existsSync(secretsFile()) ? statSync(secretsFile()).mtimeMs : 0
    const deadline = Date.now() + 15 * 60 * 1000
    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 700))
      if (existsSync(declinedFile(name))) {
        rmSync(declinedFile(name), { force: true })
        return `The person declined to give ${name}. Don't ask again in this task; carry on without it or explain what can't be done.`
      }
      if (existsSync(savedFile(name))) {
        rmSync(savedFile(name), { force: true })
        return `Saved. Use it as {{secret:${name}}} in http_request; you will never see the value.`
      }
      // An older Caimex One writes secrets.json and leaves no marker.
      if (
        existsSync(secretsFile()) &&
        statSync(secretsFile()).mtimeMs > before &&
        hasSecret(name)
      )
        return `Saved. Use it as {{secret:${name}}} in http_request; you will never see the value.`
    }
    return `No answer after 15 minutes. Ask again later if it's still needed.`
  },
}

// ---------------------------------------------------------------------------
// notify: a desktop notification, so a long or scheduled task can say it's done.

const notifyText = (text: string, limit: number) => text.replace(/[\r\n]+/g, " ").trim().slice(0, limit)

export function notificationCommand(
  title: string,
  message: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } | undefined {
  const cleanTitle = notifyText(title, 80) || "Caimex"
  const cleanMessage = notifyText(message, 240)
  if (platform === "darwin") {
    const quote = (text: string) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
    return {
      command: "osascript",
      args: ["-e", `display notification ${quote(cleanMessage)} with title ${quote(cleanTitle)}`],
    }
  }
  if (platform === "linux") {
    return {
      command: "notify-send",
      args: [cleanTitle, cleanMessage],
    }
  }
  if (platform === "win32") {
    const psQuote = (text: string) => `'${text.replace(/'/g, "''")}'`
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$n = New-Object System.Windows.Forms.NotifyIcon;",
      "$n.Icon = [System.Drawing.SystemIcons]::Information;",
      "$n.Visible = $true;",
      `$n.ShowBalloonTip(5000, ${psQuote(cleanTitle)}, ${psQuote(cleanMessage)}, [System.Windows.Forms.ToolTipIcon]::Info);`,
      "Start-Sleep -Milliseconds 200;",
      "$n.Dispose()",
    ].join(" ")
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-NonInteractive", "-Command", script],
    }
  }
  return undefined
}

export async function sendNotification(
  title: string,
  message: string,
  deps?: {
    platform?: NodeJS.Platform
    run?: (command: string, args: string[]) => Promise<unknown>
  },
): Promise<string> {
  const platform = deps?.platform ?? process.platform
  const spec = notificationCommand(title, message, platform)
  if (!spec) return `Notifications are not supported on ${platform}; nothing was shown.`
  const run = deps?.run ?? ((command: string, args: string[]) => exec(command, args))
  try {
    await run(spec.command, spec.args)
    return "Notification shown."
  } catch (error) {
    if (platform === "linux") {
      return "Notifications require notify-send on Linux, which is not installed or unavailable; nothing was shown."
    }
    throw error
  }
}

const notify: ToolSpec = {
  description:
    "Show a desktop notification to the user. Use it once when a long-running or scheduled task finishes or needs the user's attention; keep the message under 120 characters.",
  parameters: {
    type: "object",
    properties: {
      title: { type: "string" },
      message: { type: "string" },
    },
    required: ["message"],
    additionalProperties: false,
  },
  execute: async (input) => sendNotification(str(input?.title) ?? "Caimex", str(input?.message) ?? ""),
}


// ---------------------------------------------------------------------------
// save_skill: the learning loop. A mode that had to work something out writes it down,
// and the next task starts with it in its catalogue instead of working it out again.
//
// 2.x gives plugin tools no permission prompt, so this one is safe on its own terms:
// it writes one Markdown file, only ever inside the learned-skills folder, under a name
// that cannot contain a path separator. Learned skills live in the work folder rather
// than in the plugin so they belong to the person — visible, editable, deletable — and
// they are filed under their own id, so one can never quietly replace a shipped skill.

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const saveSkill: ToolSpec = {
  description:
    "Write down a way of working you had to figure out, so later tasks start with it instead of working it out again. Use it after finishing something non-obvious that will come up again: a format that worked, how to judge a kind of source, a sequence of steps. Write it as instructions for next time, not as a record of this task. Do not use it for findings or results; those belong in the task's own files.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: 'Short kebab-case name, e.g. "tender-comparison"' },
      description: {
        type: "string",
        description: "One line saying when to load this. It is all the routing has to go on, so be concrete.",
      },
      body: { type: "string", description: "The procedure in Markdown: when it applies, then the steps." },
    },
    required: ["name", "description", "body"],
    additionalProperties: false,
  },
  execute: async (input, context) => {
    const name = (str(input?.name) ?? "").trim()
    // One line only: a newline here would end the front matter early.
    const description = (str(input?.description) ?? "").replace(/\s+/g, " ").trim()
    const body = (str(input?.body) ?? "").trim()
    if (!SKILL_NAME.test(name))
      throw new Error(`"${name}" isn't a usable skill name. Use lowercase words joined by hyphens, like "tender-comparison".`)
    if (!description) throw new Error("A skill needs a one-line description; it decides when the skill gets loaded.")
    if (!body) throw new Error("A skill needs a body: the steps to follow when it applies.")

    const directory = learnedSkillsDir()
    mkdirSync(directory, { recursive: true })
    const path = join(directory, `${name}.md`)
    const existed = existsSync(path)
    writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`)
    await context.reloadSkills()
    return `${existed ? "Updated" : "Saved"} the skill "${name}" (${path}). It is in the catalogue for the next task.`
  },
}

const TOOLS: Record<string, ToolSpec> = {
  read_document: readDocument,
  http_request: httpRequest,
  notify,
  save_skill: saveSkill,
  memory: memoryTool,
  ask_secret: askSecret,
  search_conversations: searchConversations,
  ...lspTools,
  ...visualTools,
}

export async function registerTools(ctx: Plugin.Context) {
  await ctx.tool.transform((editor) => {
    for (const [name, spec] of Object.entries(TOOLS))
      editor.add({
        name,
        description: spec.description,
        input: spec.parameters as never,
        options: { codemode: false },
        execute: async (input) => {
          try {
            return {
              content: await spec.execute(input, {
                directory: ctx.location.directory,
                reloadSkills: () => ctx.skill.reload(),
              }),
            }
          } catch (error) {
            return { content: `Failed: ${error instanceof Error ? error.message : String(error)}` }
          }
        },
      })
  })
}
