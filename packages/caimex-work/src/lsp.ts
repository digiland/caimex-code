import { spawn, type ChildProcess } from "node:child_process"
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"

// code_navigation: go to definition, find references, hover, diagnostics and symbols,
// answered by a real language server for the file's language. The daemon core has no
// LSP runtime, so this is a small self-contained client: it finds a server on disk
// (never downloads one), speaks JSON-RPC over stdio, keeps one server per project root
// alive for a few minutes and shuts it down when idle.

type ToolContext = { directory: string; reloadSkills: () => Promise<void> }
type ToolSpec = {
  description: string
  parameters: Record<string, unknown>
  execute: (input: any, context: ToolContext) => Promise<string>
}

const FIRST_TIMEOUT = 20_000
const TIMEOUT = 10_000
const IDLE_MS = 5 * 60_000
const DIAGNOSTICS_WAIT = 8_000
const MAX_RESULTS = 50
const MAX_HOVER = 2_000

// ---------------------------------------------------------------------------
// Servers

type Candidate = { command: string; args: string[]; local?: boolean }
type Language = {
  name: string
  extensions: Record<string, string> // extension -> languageId
  candidates: Candidate[]
  markers: string[] // files that mark a project root for this language
  install: string
}

const LANGUAGES: Language[] = [
  {
    name: "TypeScript/JavaScript",
    extensions: {
      ".ts": "typescript",
      ".mts": "typescript",
      ".cts": "typescript",
      ".tsx": "typescriptreact",
      ".js": "javascript",
      ".mjs": "javascript",
      ".cjs": "javascript",
      ".jsx": "javascriptreact",
    },
    candidates: [
      { command: "node_modules/.bin/typescript-language-server", args: ["--stdio"], local: true },
      { command: "typescript-language-server", args: ["--stdio"] },
      { command: "vtsls", args: ["--stdio"] },
    ],
    markers: ["tsconfig.json", "jsconfig.json", "package.json"],
    install: "No TypeScript language server. Install it with `npm i -g typescript-language-server typescript`.",
  },
  {
    name: "Python",
    extensions: { ".py": "python", ".pyi": "python" },
    candidates: [
      { command: "basedpyright-langserver", args: ["--stdio"] },
      { command: "pyright-langserver", args: ["--stdio"] },
      { command: "pylsp", args: [] },
    ],
    markers: ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "pyrightconfig.json"],
    install: "No Python language server. Install one with `npm i -g pyright` (or `pip install basedpyright`, or `pip install python-lsp-server`).",
  },
  {
    name: "Go",
    extensions: { ".go": "go" },
    candidates: [{ command: "gopls", args: [] }],
    markers: ["go.work", "go.mod"],
    install: "No Go language server. Install it with `go install golang.org/x/tools/gopls@latest`.",
  },
  {
    name: "Rust",
    extensions: { ".rs": "rust" },
    candidates: [{ command: "rust-analyzer", args: [] }],
    markers: ["Cargo.toml"],
    install: "No Rust language server. Install it with `rustup component add rust-analyzer`.",
  },
  {
    name: "C/C++/Objective-C",
    extensions: {
      ".c": "c",
      ".h": "c",
      ".cc": "cpp",
      ".cpp": "cpp",
      ".cxx": "cpp",
      ".hpp": "cpp",
      ".hh": "cpp",
      ".hxx": "cpp",
      ".m": "objective-c",
      ".mm": "objective-cpp",
    },
    candidates: [{ command: "clangd", args: [] }],
    markers: ["compile_commands.json", "compile_flags.txt", ".clangd", "CMakeLists.txt", "Makefile"],
    install: "No C/C++ language server. Install clangd (`xcode-select --install` on macOS, or `brew install llvm`).",
  },
  {
    name: "Swift",
    extensions: { ".swift": "swift" },
    candidates: [{ command: "sourcekit-lsp", args: [] }],
    markers: ["Package.swift"],
    install: "No Swift language server. sourcekit-lsp ships with Xcode and the Swift toolchain (`xcode-select --install`).",
  },
]

const languageFor = (file: string) => {
  const ext = extname(file).toLowerCase()
  for (const language of LANGUAGES) {
    const id = language.extensions[ext]
    if (id) return { language, languageId: id }
  }
  return undefined
}

// The daemon may run with a thin PATH (launched from the app, not a shell), so look in
// the usual install places too.
const extraDirs = () => {
  const home = homedir()
  return [
    join(home, ".cargo/bin"),
    join(home, "go/bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".bun/bin"),
    join(home, ".local/bin"),
    join(home, ".npm-global/bin"),
    "/usr/bin",
  ]
}
const searchPath = () => {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  for (const dir of extraDirs()) if (!dirs.includes(dir)) dirs.push(dir)
  return dirs
}
const isFile = (path: string) => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
function which(command: string) {
  for (const dir of searchPath()) {
    const full = join(dir, command)
    if (isFile(full)) return full
  }
  return undefined
}
function resolveCandidate(candidate: Candidate, root: string, workspace: string) {
  if (candidate.local) {
    // The project's own copy, looked for from the project root up to the workspace.
    let dir = root
    while (true) {
      const full = join(dir, candidate.command)
      if (isFile(full)) return full
      if (dir === workspace || dirname(dir) === dir) break
      dir = dirname(dir)
    }
    return undefined
  }
  return which(candidate.command)
}

// ---------------------------------------------------------------------------
// JSON-RPC client

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
type Diagnostic = { range: Range; severity?: number; message: string; source?: string; code?: unknown }
type Position = { line: number; character: number }
type Range = { start: Position; end: Position }

class LspClient {
  readonly key: string
  readonly root: string
  readonly command: string
  readonly label: string
  private proc: ChildProcess
  private buffer = Buffer.alloc(0)
  private nextId = 1
  private pending = new Map<number, Pending>()
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private stderr = ""
  private progress = new Set<string | number>()
  private lastProgressAt = 0
  private diagnosticListeners = new Set<(uri: string) => void>()
  readonly diagnostics = new Map<string, Diagnostic[]>()
  readonly diagnosticsAt = new Map<string, number>()
  readonly open = new Map<string, { version: number; text: string }>()
  capabilities: any = {}
  ready: Promise<void>
  readyAt = 0
  dead = false
  deathReason = ""

  constructor(key: string, root: string, command: string, args: string[], label: string) {
    this.key = key
    this.root = root
    this.command = command
    this.label = label
    const env = { ...process.env, PATH: searchPath().join(delimiter) }
    this.proc = spawn(command, args, { cwd: root, stdio: ["pipe", "pipe", "pipe"], env })
    // An idle server must not keep the daemon (or a test) alive on its own; a request
    // in flight keeps its own timer, which does.
    this.proc.unref()
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr] as any[]) stream?.unref?.()
    this.proc.stdin?.on("error", () => {})
    this.proc.stdout?.on("data", (chunk: Buffer) => this.onData(chunk))
    this.proc.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-2000)
    })
    this.proc.on("error", (error) => this.die(error.message))
    this.proc.on("exit", (code, signal) => this.die(`exited (${signal ?? code})`))
    this.ready = this.initialize()
    this.touch()
  }

  get stderrTail() {
    return this.stderr.trim().split("\n").slice(-5).join("\n")
  }
  get busy() {
    return this.progress.size > 0
  }

  private async initialize() {
    const rootUri = pathToFileURL(this.root).href
    const symbolKind = { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) }
    const result = await this.request(
      "initialize",
      {
        processId: process.pid,
        clientInfo: { name: "caimex-work" },
        rootUri,
        rootPath: this.root,
        workspaceFolders: [{ uri: rootUri, name: this.root.split(sep).pop() || "workspace" }],
        capabilities: {
          general: { positionEncodings: ["utf-16"] },
          window: { workDoneProgress: true },
          workspace: { configuration: true, workspaceFolders: true, symbol: { symbolKind } },
          textDocument: {
            synchronization: { dynamicRegistration: false, didSave: false, willSave: false },
            hover: { contentFormat: ["markdown", "plaintext"] },
            definition: { linkSupport: true },
            references: {},
            documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind },
            publishDiagnostics: { relatedInformation: false, versionSupport: false },
          },
        },
      },
      FIRST_TIMEOUT,
    )
    this.capabilities = result?.capabilities ?? {}
    this.notify("initialized", {})
    this.readyAt = Date.now()
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n")
      if (headerEnd < 0) return
      const header = this.buffer.subarray(0, headerEnd).toString("ascii")
      const match = /content-length:\s*(\d+)/i.exec(header)
      if (!match) {
        // Not a frame we understand; drop the header and resync.
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const length = Number(match[1])
      const start = headerEnd + 4
      if (this.buffer.length < start + length) return
      const body = this.buffer.subarray(start, start + length).toString("utf8")
      this.buffer = this.buffer.subarray(start + length)
      let message: any
      try {
        message = JSON.parse(body)
      } catch {
        continue
      }
      this.onMessage(message)
    }
  }

  private onMessage(message: any) {
    const hasId = message.id !== undefined && message.id !== null
    if (hasId && typeof message.method === "string") return this.onServerRequest(message)
    if (hasId) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(message.error.message ?? "request failed"))
      else pending.resolve(message.result)
      return
    }
    if (message.method === "textDocument/publishDiagnostics") {
      const uri = message.params?.uri
      if (typeof uri !== "string") return
      this.diagnostics.set(uri, message.params.diagnostics ?? [])
      this.diagnosticsAt.set(uri, Date.now())
      for (const listener of this.diagnosticListeners) listener(uri)
    } else if (message.method === "$/progress") {
      const token = message.params?.token
      const kind = message.params?.value?.kind
      this.lastProgressAt = Date.now()
      if (kind === "begin") this.progress.add(token)
      else if (kind === "end") this.progress.delete(token)
    }
  }

  private onServerRequest(message: any) {
    let result: unknown = null
    let error: { code: number; message: string } | undefined
    switch (message.method) {
      case "workspace/configuration":
        result = (message.params?.items ?? []).map(() => null)
        break
      case "workspace/workspaceFolders":
        result = [{ uri: pathToFileURL(this.root).href, name: this.root.split(sep).pop() || "workspace" }]
        break
      case "workspace/applyEdit":
        result = { applied: false }
        break
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
      case "window/showMessageRequest":
      case "workspace/semanticTokens/refresh":
      case "workspace/inlayHint/refresh":
      case "workspace/codeLens/refresh":
      case "workspace/diagnostic/refresh":
        result = null
        break
      default:
        error = { code: -32601, message: `unsupported: ${message.method}` }
    }
    this.send(error ? { jsonrpc: "2.0", id: message.id, error } : { jsonrpc: "2.0", id: message.id, result })
  }

  private send(message: unknown) {
    if (this.dead) return
    const body = Buffer.from(JSON.stringify(message), "utf8")
    this.proc.stdin?.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]))
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params })
  }

  request(method: string, params: unknown, timeout = TIMEOUT): Promise<any> {
    if (this.dead) return Promise.reject(new Error(`the ${this.label} server ${this.deathReason}`))
    this.touch()
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.notify("$/cancelRequest", { id })
        reject(new TimeoutError(`${method} timed out after ${Math.round(timeout / 1000)} s`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ jsonrpc: "2.0", id, method, params })
    })
  }

  // Wait until the server stops reporting work (indexing, cargo check), or the deadline.
  async waitIdle(maxMs: number) {
    const start = Date.now()
    while (Date.now() - start < maxMs && !this.dead) {
      await sleep(200)
      if (Date.now() - start < 500) continue
      if (this.progress.size === 0 && Date.now() - this.lastProgressAt > 800) return
    }
  }

  // Resolves after a fresh publishDiagnostics for `uri` (newer than `since`) has settled.
  async waitDiagnostics(uri: string, since: number, maxMs: number) {
    const start = Date.now()
    let wake: (() => void) | undefined
    const listener = (published: string) => {
      if (published === uri) wake?.()
    }
    this.diagnosticListeners.add(listener)
    try {
      while (Date.now() - start < maxMs && !this.dead) {
        const at = this.diagnosticsAt.get(uri) ?? 0
        const fresh = at >= since
        if (fresh && !this.busy && Date.now() - at > 600) return true
        await new Promise<void>((done) => {
          wake = done
          setTimeout(done, 200)
        })
      }
      return (this.diagnosticsAt.get(uri) ?? 0) >= since
    } finally {
      this.diagnosticListeners.delete(listener)
    }
  }

  // Make the server see the file as it is on disk now.
  sync(path: string, languageId: string) {
    const uri = pathToFileURL(path).href
    const text = readFileSync(path, "utf8")
    const known = this.open.get(uri)
    if (!known) {
      this.open.set(uri, { version: 1, text })
      this.notify("textDocument/didOpen", { textDocument: { uri, languageId, version: 1, text } })
      return { uri, text, changed: true }
    }
    if (known.text !== text) {
      known.version += 1
      known.text = text
      this.notify("textDocument/didChange", { textDocument: { uri, version: known.version }, contentChanges: [{ text }] })
      return { uri, text, changed: true }
    }
    return { uri, text, changed: false }
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => void this.shutdown(), IDLE_MS)
    this.idleTimer.unref?.()
  }

  async shutdown() {
    if (this.dead) return
    servers.delete(this.key)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    try {
      await this.request("shutdown", null, 2_000)
      this.notify("exit", null)
    } catch {}
    await sleep(300)
    this.kill()
  }

  kill() {
    if (!this.dead) {
      try {
        this.proc.kill()
      } catch {}
    }
    this.die("was shut down")
  }

  private die(reason: string) {
    if (this.dead) return
    this.dead = true
    this.deathReason = reason
    servers.delete(this.key)
    if (this.idleTimer) clearTimeout(this.idleTimer)
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(new Error(`the ${this.label} server ${reason}`))
    }
    this.pending.clear()
  }
}

class TimeoutError extends Error {}
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

const servers = new Map<string, LspClient>()

/** Shut down every language server this process started. */
export async function shutdownLanguageServers() {
  await Promise.all([...servers.values()].map((client) => client.shutdown()))
}
process.on("exit", () => {
  for (const client of servers.values()) client.kill()
})

// The nearest folder (inside the workspace) that looks like a project for this language.
function projectRoot(file: string, language: Language, workspace: string) {
  let dir = dirname(file)
  while (true) {
    if (language.markers.some((marker) => existsSync(join(dir, marker)))) return dir
    if (dir === workspace || dirname(dir) === dir || !inside(workspace, dir)) return workspace
    dir = dirname(dir)
  }
}

async function serverFor(language: Language, root: string, workspace: string): Promise<LspClient | string> {
  // First candidate that exists and starts wins; one that exists but fails to start
  // (a rustup proxy without the component, a TS server without typescript) falls
  // through to the next.
  const failures: string[] = []
  for (const candidate of language.candidates) {
    const path = resolveCandidate(candidate, root, workspace)
    if (!path) continue
    const key = `${root}\0${path}`
    let client = servers.get(key)
    if (!client || client.dead) {
      client = new LspClient(key, root, path, candidate.args, candidate.command.split("/").pop()!)
      servers.set(key, client)
    }
    try {
      await client.ready
      return client
    } catch (error) {
      const tail = client.stderrTail
      client.kill()
      failures.push(`${path} did not start: ${(error as Error).message}.${tail ? `\nIts last output:\n${tail}` : ""}${startHint(tail)}`)
    }
  }
  if (!failures.length) return language.install
  return `The ${language.name} language server could not start.\n${failures.join("\n")}`
}

function startHint(stderr: string) {
  if (/Unknown binary 'rust-analyzer'|rust-analyzer.*is not installed/i.test(stderr))
    return "\nThat is rustup's stub; install the real server with `rustup component add rust-analyzer`."
  if (/typescript/i.test(stderr) && /(find|valid|installation)/i.test(stderr))
    return "\nIt needs a `typescript` package: add it to the project (`npm i -D typescript`) or install it globally (`npm i -g typescript`)."
  return ""
}

// ---------------------------------------------------------------------------
// Paths and positions

const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}
const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function displayPath(workspace: string, uriOrPath: string) {
  let path = uriOrPath
  if (uriOrPath.startsWith("file:")) {
    try {
      path = fileURLToPath(uriOrPath)
    } catch {}
  }
  const realWorkspace = real(workspace)
  for (const base of [workspace, realWorkspace]) {
    if (inside(base, path)) return relative(base, path) || "."
  }
  const resolved = real(path)
  if (inside(realWorkspace, resolved)) return relative(realWorkspace, resolved)
  return path.replace(homedir(), "~")
}

function lineReader() {
  const cache = new Map<string, string[] | null>()
  return (uriOrPath: string, line: number) => {
    let path = uriOrPath
    if (uriOrPath.startsWith("file:")) {
      try {
        path = fileURLToPath(uriOrPath)
      } catch {
        return ""
      }
    }
    if (!cache.has(path)) {
      try {
        cache.set(path, readFileSync(path, "utf8").split(/\r?\n/))
      } catch {
        cache.set(path, null)
      }
    }
    const text = cache.get(path)?.[line]?.trim() ?? ""
    return text.length > 160 ? `${text.slice(0, 157)}...` : text
  }
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const wordRegex = (symbol: string) => new RegExp(`(?<![A-Za-z0-9_$])${escapeRegex(symbol)}(?![A-Za-z0-9_$])`)

// Turn the model's 1-based line/column/symbol into an LSP position, or explain why not.
function position(text: string, input: { line?: number; column?: number; symbol?: string }): Position | string {
  const lines = text.split(/\r?\n/)
  const symbol = typeof input.symbol === "string" && input.symbol.trim() ? input.symbol.trim() : undefined
  const line = Number.isFinite(input.line) ? Math.floor(input.line!) : undefined
  const column = Number.isFinite(input.column) ? Math.floor(input.column!) : undefined
  if (line === undefined) {
    if (!symbol) return "Give `line` and `column`, or `symbol` (optionally with `line`), to say which identifier you mean."
    const regex = wordRegex(symbol)
    for (let i = 0; i < lines.length; i++) {
      const match = regex.exec(lines[i]!)
      if (match) return { line: i, character: match.index }
    }
    return `\`${symbol}\` does not appear as a whole word in this file. Use workspace_symbols to find where it lives.`
  }
  if (line < 1 || line > lines.length) return `Line ${line} is out of range; the file has ${lines.length} lines.`
  const lineText = lines[line - 1]!
  if (symbol) {
    const regex = wordRegex(symbol)
    if (column !== undefined) {
      // Prefer the occurrence that covers the column, else the first one on the line.
      const global = new RegExp(regex.source, "g")
      for (const match of lineText.matchAll(global)) {
        if (column - 1 >= match.index! && column - 1 < match.index! + symbol.length) return { line: line - 1, character: match.index! }
      }
    }
    const match = regex.exec(lineText)
    if (match) return { line: line - 1, character: match.index }
    const elsewhere: number[] = []
    for (let i = 0; i < lines.length && elsewhere.length < 5; i++) if (regex.test(lines[i]!)) elsewhere.push(i + 1)
    return (
      `\`${symbol}\` is not on line ${line} (${JSON.stringify(lineText.trim().slice(0, 120))}).` +
      (elsewhere.length ? ` It appears on line${elsewhere.length > 1 ? "s" : ""} ${elsewhere.join(", ")}.` : " It does not appear in this file.")
    )
  }
  if (column !== undefined) {
    if (column < 1 || column > lineText.length + 1) return `Column ${column} is out of range; line ${line} has ${lineText.length} characters.`
    return { line: line - 1, character: column - 1 }
  }
  const first = lineText.search(/\S/)
  return { line: line - 1, character: Math.max(0, first) }
}

// ---------------------------------------------------------------------------
// Formatting

const SYMBOL_KINDS = [
  "",
  "file",
  "module",
  "namespace",
  "package",
  "class",
  "method",
  "property",
  "field",
  "constructor",
  "enum",
  "interface",
  "function",
  "variable",
  "constant",
  "string",
  "number",
  "boolean",
  "array",
  "object",
  "key",
  "null",
  "enum-member",
  "struct",
  "event",
  "operator",
  "type-parameter",
]
const kindName = (kind: number) => SYMBOL_KINDS[kind] ?? "symbol"
const SEVERITY = ["", "error", "warning", "info", "hint"]

type Loc = { uri: string; range: Range }
function locations(result: any): Loc[] {
  if (!result) return []
  const list = Array.isArray(result) ? result : [result]
  return list
    .map((item: any) =>
      item?.targetUri
        ? { uri: item.targetUri, range: item.targetSelectionRange ?? item.targetRange }
        : item?.uri
          ? { uri: item.uri, range: item.range }
          : undefined,
    )
    .filter((item: any): item is Loc => !!item?.range)
}

function formatLocations(workspace: string, locs: Loc[], limit = MAX_RESULTS) {
  const read = lineReader()
  const seen = new Set<string>()
  const unique = locs.filter((loc) => {
    const key = `${loc.uri}:${loc.range.start.line}:${loc.range.start.character}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const lines = unique
    .slice(0, limit)
    .map(
      (loc) =>
        `${displayPath(workspace, loc.uri)}:${loc.range.start.line + 1}:${loc.range.start.character + 1}  ${read(loc.uri, loc.range.start.line)}`,
    )
  if (unique.length > limit) lines.push(`... ${unique.length - limit} more not shown`)
  return { text: lines.join("\n"), count: unique.length }
}

function hoverText(contents: any): string {
  if (!contents) return ""
  if (typeof contents === "string") return contents
  if (Array.isArray(contents)) return contents.map(hoverText).filter(Boolean).join("\n\n")
  if (typeof contents.value === "string") {
    // MarkedString {language, value} -> fenced; MarkupContent -> as is.
    return contents.language ? `\`\`\`${contents.language}\n${contents.value}\n\`\`\`` : contents.value
  }
  return ""
}

function outline(symbols: any[]): string[] {
  const lines: string[] = []
  if (symbols.length && symbols[0]?.location) {
    // SymbolInformation[]: flat, with optional containerName.
    for (const symbol of symbols) {
      const container = symbol.containerName ? `  (in ${symbol.containerName})` : ""
      lines.push(`${kindName(symbol.kind)} ${symbol.name} (${symbol.location.range.start.line + 1})${container}`)
    }
    return lines
  }
  const walk = (list: any[], depth: number) => {
    for (const symbol of list) {
      const line = (symbol.selectionRange ?? symbol.range)?.start?.line
      const detail = symbol.detail ? `  ${String(symbol.detail).replace(/\s+/g, " ").slice(0, 80)}` : ""
      lines.push(`${"  ".repeat(depth)}${kindName(symbol.kind)} ${symbol.name} (${line === undefined ? "?" : line + 1})${detail}`)
      if (Array.isArray(symbol.children)) walk(symbol.children, depth + 1)
    }
  }
  walk(symbols, 0)
  return lines
}

const isEmpty = (result: any) => result == null || (Array.isArray(result) && result.length === 0) || (result.contents !== undefined && !hoverText(result.contents).trim())

// A request that may come back empty because the server is still loading the project:
// wait for it to finish (briefly) and ask once more.
async function ask(client: LspClient, method: string, params: unknown) {
  const timeout = Date.now() - client.readyAt < 30_000 ? FIRST_TIMEOUT : TIMEOUT
  let result = await client.request(method, params, timeout)
  // Some servers (sourcekit-lsp, rust-analyzer) answer empty for a while after start
  // without reporting progress, so a young server gets a few tries.
  for (let tries = 0; tries < 5 && isEmpty(result) && (client.busy || Date.now() - client.readyAt < 10_000); tries++) {
    await client.waitIdle(15_000)
    result = await client.request(method, params, timeout)
  }
  return result
}

// For a workspace-wide question with no file named: pick the language from project
// markers, then from the most common source file near the top of the workspace.
function guessFile(workspace: string): string | undefined {
  const skip = new Set(["node_modules", ".git", "target", "dist", "build", ".build", "out", "vendor", "__pycache__", ".venv", "venv"])
  const counts = new Map<Language, string[]>()
  const queue: [string, number][] = [[workspace, 0]]
  let seen = 0
  while (queue.length && seen < 2000) {
    const [dir, depth] = queue.shift()!
    let entries: import("node:fs").Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      seen++
      if (entry.name.startsWith(".") && entry.name !== ".") continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (depth < 4 && !skip.has(entry.name)) queue.push([full, depth + 1])
      } else if (entry.isFile()) {
        const found = languageFor(entry.name)
        if (found) counts.set(found.language, [...(counts.get(found.language) ?? []), full])
      }
    }
  }
  for (const language of LANGUAGES) {
    const files = counts.get(language)
    if (files && language.markers.some((marker) => existsSync(join(workspace, marker)))) return files[0]
  }
  let best: string[] | undefined
  for (const files of counts.values()) if (!best || files.length > best.length) best = files
  return best?.[0]
}

// ---------------------------------------------------------------------------
// The tool

const ACTIONS = ["definition", "references", "hover", "diagnostics", "document_symbols", "workspace_symbols"] as const
type Action = (typeof ACTIONS)[number]

const DESCRIPTION = `Navigate code with a real language server: the compiler's own answer, not a text match. Use it instead of grep for "where is this defined?", "who calls / uses this?", "what type is this / what does it take?", and "does this file have errors?".

Actions:
- definition: where the identifier at a position is defined. Needs path plus a position.
- references: every place the identifier at a position is used, including its definition. Needs path plus a position.
- hover: the type signature and docs of the identifier at a position. Needs path plus a position.
- diagnostics: compiler errors and warnings for one file (path). Re-run after editing to check a fix.
- document_symbols: an outline of one file (path): its functions, classes, types, fields, with line numbers.
- workspace_symbols: find symbols by name across the project (query). Give path too to choose the language when the project mixes several.

Positions: line and column are 1-based, as in path:line:col results. Instead of counting columns, pass symbol (the identifier's name) with line, and the first whole-word match on that line is used; with symbol and no line, its first occurrence in the file is used.

Paths are relative to the project folder. It needs a language server installed for the file's language (TypeScript/JavaScript, Python, Go, Rust, C/C++/Objective-C, Swift); if none is found it says what to install. The first call for a project can take a few seconds while the server loads.`

export const lspTools: Record<string, ToolSpec> = {
  code_navigation: {
    description: DESCRIPTION,
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ACTIONS], description: "What to look up." },
        path: { type: "string", description: "File, relative to the project folder. Required except for workspace_symbols." },
        line: { type: "number", description: "1-based line number." },
        column: { type: "number", description: "1-based column. Optional when symbol is given." },
        symbol: { type: "string", description: "Identifier to look up; finds its column on line (or its first occurrence in the file)." },
        query: { type: "string", description: "Name or part of a name, for workspace_symbols." },
      },
      required: ["action"],
      additionalProperties: false,
    },
    async execute(input, context) {
      try {
        return await run(input ?? {}, context)
      } catch (error) {
        if (error instanceof TimeoutError)
          return `The language server did not answer in time (${error.message}). It may still be loading the project; try again in a moment.`
        return `Code navigation failed: ${(error as Error).message}`
      }
    },
  },
}

async function run(input: any, context: ToolContext): Promise<string> {
  const action = input.action as Action
  if (!ACTIONS.includes(action)) return `Unknown action ${JSON.stringify(input.action)}. Use one of: ${ACTIONS.join(", ")}.`
  const workspace = resolve(context.directory)

  let file: string | undefined
  if (typeof input.path === "string" && input.path.trim()) {
    file = resolve(workspace, input.path.trim())
    if (!inside(workspace, file) || (existsSync(file) && !inside(real(workspace), real(file))))
      return `${input.path} is outside the project folder (${workspace}); only files inside it can be navigated.`
    if (!existsSync(file)) return `${displayPath(workspace, file)} does not exist.`
    if (!isFile(file)) return `${displayPath(workspace, file)} is a folder; give a file.`
  } else if (action !== "workspace_symbols") {
    return `${action} needs path (a file in the project).`
  }

  if (action === "workspace_symbols") {
    if (typeof input.query !== "string" || !input.query.trim()) return "workspace_symbols needs query (a symbol name or part of one)."
    file ??= guessFile(workspace)
    if (!file) return "Found no source files in a language with a supported server here; give path to a file to choose the language."
  }

  const found = languageFor(file!)
  if (!found)
    return `No language server is configured for ${extname(file!) || "files without an extension"} files. Supported: ${LANGUAGES.map((l) => l.name).join(", ")}.`
  const { language, languageId } = found
  const root = projectRoot(file!, language, workspace)
  const client = await serverFor(language, root, workspace)
  if (typeof client === "string") return client

  const synced = client.sync(file!, languageId)
  const syncedAt = Date.now()
  const rel = displayPath(workspace, file!)
  const textDocument = { uri: synced.uri }
  const stillLoading = () => (client.busy ? "\n(The language server is still indexing; results may be incomplete. Try again shortly.)" : "")

  if (action === "diagnostics") {
    const since = synced.changed ? syncedAt - 50 : 0
    const fresh = await client.waitDiagnostics(synced.uri, since, DIAGNOSTICS_WAIT)
    const list = client.diagnostics.get(synced.uri) ?? []
    if (!fresh && list.length === 0)
      return `No diagnostics reported for ${rel} yet; the ${client.label} server may still be indexing. Try again shortly.`
    if (list.length === 0) return `${rel}: no errors or warnings.${stillLoading()}`
    const sorted = [...list].sort((a, b) => (a.severity ?? 1) - (b.severity ?? 1) || a.range.start.line - b.range.start.line)
    const lines = sorted.slice(0, MAX_RESULTS).map((d) => {
      const message = d.message.replace(/\s+/g, " ").trim()
      const source = d.source ? ` (${d.source}${d.code !== undefined && d.code !== null && typeof d.code !== "object" ? ` ${d.code}` : ""})` : ""
      return `${rel}:${d.range.start.line + 1}:${d.range.start.character + 1} ${SEVERITY[d.severity ?? 1] ?? "error"} ${message.length > 300 ? `${message.slice(0, 297)}...` : message}${source}`
    })
    if (sorted.length > MAX_RESULTS) lines.push(`... ${sorted.length - MAX_RESULTS} more not shown`)
    const errors = list.filter((d) => (d.severity ?? 1) === 1).length
    return `${rel}: ${errors} error${errors === 1 ? "" : "s"}, ${list.length - errors} other\n${lines.join("\n")}${stillLoading()}`
  }

  if (action === "document_symbols") {
    if (!client.capabilities.documentSymbolProvider) return `The ${client.label} server does not provide document symbols.`
    const result = await ask(client, "textDocument/documentSymbol", { textDocument })
    const lines = outline(Array.isArray(result) ? result : [])
    if (!lines.length) return `No symbols found in ${rel}.${stillLoading()}`
    const limit = 200
    return `${rel}:\n${lines.slice(0, limit).join("\n")}${lines.length > limit ? `\n... ${lines.length - limit} more not shown` : ""}${stillLoading()}`
  }

  if (action === "workspace_symbols") {
    if (!client.capabilities.workspaceSymbolProvider) return `The ${client.label} server does not search workspace symbols; try document_symbols on a file.`
    const query = input.query.trim()
    const result = await ask(client, "workspace/symbol", { query })
    const list: any[] = Array.isArray(result) ? result : []
    if (!list.length) return `No symbols matching "${query}".${stillLoading()}`
    const read = lineReader()
    const lines = list.slice(0, MAX_RESULTS).map((symbol) => {
      const loc = symbol.location ?? {}
      const where = loc.range
        ? `${displayPath(workspace, loc.uri)}:${loc.range.start.line + 1}:${loc.range.start.character + 1}`
        : displayPath(workspace, loc.uri ?? "?")
      const container = symbol.containerName ? ` (in ${symbol.containerName})` : ""
      const code = loc.range ? `  ${read(loc.uri, loc.range.start.line)}` : ""
      return `${kindName(symbol.kind)} ${symbol.name}${container}  ${where}${code}`
    })
    if (list.length > MAX_RESULTS) lines.push(`... ${list.length - MAX_RESULTS} more not shown; narrow the query`)
    return lines.join("\n") + stillLoading()
  }

  // definition, references, hover: a position in the file.
  const pos = position(synced.text, input)
  if (typeof pos === "string") return pos
  const word = /[A-Za-z0-9_$]+/.exec(synced.text.split(/\r?\n/)[pos.line]!.slice(pos.character))?.[0]
  const at = `${rel}:${pos.line + 1}:${pos.character + 1}${word ? ` (${word})` : ""}`
  const params = { textDocument, position: pos }

  if (action === "hover") {
    const result = await ask(client, "textDocument/hover", params)
    let text = hoverText(result?.contents).trim()
    if (!text) return `No type information at ${at}.${stillLoading()}`
    if (text.length > MAX_HOVER) text = `${text.slice(0, MAX_HOVER)}\n... (trimmed)`
    return `${at}:\n${text}`
  }

  if (action === "definition") {
    const result = await ask(client, "textDocument/definition", params)
    const locs = locations(result)
    if (!locs.length) return `No definition found for ${at}.${stillLoading()}`
    const { text } = formatLocations(workspace, locs)
    return `Definition of ${at}:\n${text}`
  }

  const result = await ask(client, "textDocument/references", { ...params, context: { includeDeclaration: true } })
  const locs = locations(result).sort((a, b) =>
    a.uri === b.uri ? a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character : a.uri < b.uri ? -1 : 1,
  )
  if (!locs.length) return `No references found for ${at}.${stillLoading()}`
  const { text, count } = formatLocations(workspace, locs)
  return `${count} reference${count === 1 ? "" : "s"} to ${at}:\n${text}${stillLoading()}`
}
