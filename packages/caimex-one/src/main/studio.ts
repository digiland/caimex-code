import {
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve } from "node:path"
import { Readable } from "node:stream"
import { pathToFileURL } from "node:url"
import { createHash } from "node:crypto"
import { BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, nativeImage, net, protocol, shell } from "electron"

// What the app does with the files a thread makes: shows them (designs, images,
// documents) in a sandboxed preview, saves generated images beside the work, exports
// a design to PNG or PDF with the browser engine Electron already carries, and keeps
// the memory files the work plugin writes.

export const PREVIEW = "preview"

// Only folders a thread works in are ever served, and only once the window has asked
// for that folder; anything else is a 404.
const allowed = new Set<string>()

type GatewayImageModel = {
  id: string
  owned_by?: string
  featured?: boolean
  pricing?: { image_per_unit?: string }
  capabilities?: string[]
}
export type ImageCatalogEntry = { id: string; maker?: string; perImage?: number; edits: boolean; featured: boolean }
let catalog: { at: number; list: ImageCatalogEntry[] } | undefined
const inside = (path: string, root: string) => {
  const rel = relative(root, path)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}
// Real paths on both sides: a symlink inside an allowed folder must not reach outside it.
const real = (path: string) => {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}
const servable = (path: string) => {
  const target = real(path)
  return [...allowed].some((root) => inside(target, root))
}
// What may be allowed at all: a folder or file in the person's home, an external drive
// (/Volumes) or the temp folder (where the service saves what it makes), never home
// itself or a system folder. The
// window asks for folders as threads open; this is the backstop if it ever asks wrongly.
const allowable = (path: string) => {
  const target = real(path)
  const home = real(homedir())
  const roots = [home, real(tmpdir()), "/private/tmp", "/tmp", "/private/var/folders", "/Volumes"]
  return target !== home && roots.some((root) => target !== root && inside(target, root))
}
const allow = (path: string) => {
  if (!allowable(path)) return false
  allowed.add(real(path))
  return true
}

// Registered before the app is ready (see index.ts).
export const previewScheme = {
  scheme: PREVIEW,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
}

// What the assistant makes that the app shows as a picture or a video.
const PICTURE = /\.(png|jpe?g|webp|gif)$/i
const VIDEO = /\.(mp4|m4v|mov|webm)$/i
const MEDIA = /\.(png|jpe?g|webp|gif|mp4|m4v|mov|webm)$/i

// A video is played in pieces: the player asks for byte ranges to start quickly and to
// seek, and a whole-file answer would make it wait for, and hold, the entire file.
function serveVideo(path: string, range: string | null) {
  const size = statSync(path).size
  const type = TYPES[extname(path).toLowerCase()] ?? "video/mp4"
  const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!match) {
    const body = Readable.toWeb(createReadStream(path)) as unknown as ReadableStream
    return new Response(body, {
      headers: { "content-type": type, "content-length": String(size), "accept-ranges": "bytes" },
    })
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  if (start >= size || start > end)
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } })
  const body = Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream
  return new Response(body, {
    status: 206,
    headers: {
      "content-type": type,
      "content-length": String(end - start + 1),
      "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes",
    },
  })
}

// Galleries ask for preview://file/<path>?thumb=<width>: a small JPEG instead of the
// whole picture, which for a 4K render is the difference between a grid that fills in
// at once and one that stays grey. Kept per file and size until the file changes.
const THUMBABLE = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".heic"])
const thumbs = new Map<string, Buffer>()
function thumbnail(path: string, width: number) {
  const key = `${path}:${width}:${statSync(path).mtimeMs}`
  const kept = thumbs.get(key)
  if (kept) return kept
  try {
    // Quick Look thumbnails come back as a generic file icon for some PNGs, so decode
    // and shrink the picture itself; the result is cached, so each file costs this once.
    const full = nativeImage.createFromPath(path)
    const image = full.isEmpty() ? full : full.resize({ width: Math.min(width, full.getSize().width), quality: "good" })
    if (image.isEmpty()) return undefined
    const jpeg = image.toJPEG(82)
    if (thumbs.size > 400) thumbs.delete(thumbs.keys().next().value!)
    thumbs.set(key, jpeg)
    return jpeg
  } catch {
    return undefined
  }
}

// preview://file/<absolute path>. A design's relative links (its images, its CSS) resolve
// against its own folder, so a multi-file design works as written.
export function servePreview() {
  protocol.handle(PREVIEW, async (request) => {
    const url = new URL(request.url)
    if (url.host === "visual") return serveVisual(url.pathname.slice(1))
    if (url.host === "avatar") return serveAvatar(decodeURIComponent(url.pathname.slice(1)))
    const path = normalize(decodeURIComponent(url.pathname))
    if (
      url.host !== "file" ||
      !isAbsolute(path) ||
      !servable(path) ||
      !existsSync(path) ||
      statSync(path).isDirectory()
    )
      return new Response("Not found", { status: 404 })
    if (VIDEO.test(path)) return serveVideo(path, request.headers.get("range"))
    const thumb = Number(url.searchParams.get("thumb"))
    if (thumb > 0 && THUMBABLE.has(extname(path).toLowerCase())) {
      const small = thumbnail(path, Math.min(thumb, 1024))
      if (small) return new Response(new Uint8Array(small), { headers: { "content-type": "image/jpeg", "cache-control": "max-age=3600" } })
    }
    const response = await net.fetch(pathToFileURL(path).toString())
    const headers = new Headers(response.headers)
    headers.set("content-type", TYPES[extname(path).toLowerCase()] ?? "application/octet-stream")
    // A design may pull fonts and pictures from the web, but it can't phone home with
    // forms or open windows; the iframe's sandbox keeps it away from the app itself.
    headers.set("cache-control", "no-store")
    // A design is the agent's HTML, and every preview://file page shares one origin with
    // every allowed folder. Shown in the app it sits in a sandboxed frame, but exported it
    // loads as a page of its own; either way it may draw with web fonts and pictures but
    // may not read other files (fetch, frames, workers) or send anything out (forms).
    if (/\.(html?|svg)$/i.test(path))
      headers.set(
        "content-security-policy",
        "connect-src 'none'; form-action 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'",
      )
    return new Response(response.body, { status: response.status, headers })
  })
}

// ---------------------------------------------------------------------------
// Visuals: the small pages an agent shows inline with show_visual. The window hands one
// over (its HTML and the colours to start in) and gets back a preview://visual/<key>
// address. The page gets a content policy of its own: inline scripts and a few library
// CDNs, no network, no forms; its frame's sandbox keeps it off the app's origin.

const VISUAL_HOSTS = "https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com"
const VISUAL_POLICY = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${VISUAL_HOSTS}`,
  `style-src 'unsafe-inline' https://fonts.googleapis.com ${VISUAL_HOSTS}`,
  "font-src data: https://fonts.gstatic.com",
  "img-src data: blob:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ")

// What every visual starts with: the colours, a size report for the frame's height,
// links handed to the app, and live theme changes.
const visualHead = (vars: string, appearance: string) => `<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<style id="caimex-theme">:root{${vars}}</style>
<style>:root{color-scheme:${appearance}}html,body{margin:0;padding:0;background:transparent;color:var(--foreground);font:14px/1.5 var(--font-sans);-webkit-font-smoothing:antialiased}body{padding:2px}*{box-sizing:border-box}a{color:var(--primary)}</style>
<script>(()=>{const post=(m)=>parent.postMessage(Object.assign({caimexVisual:true},m),"*");let last=0;const size=()=>{const h=Math.ceil(document.documentElement.getBoundingClientRect().height);if(h!==last){last=h;post({type:"size",height:h})}};addEventListener("load",size);new ResizeObserver(size).observe(document.documentElement);addEventListener("message",(e)=>{if(e.source!==parent||!e.data||e.data.caimexTheme!==true)return;document.getElementById("caimex-theme").textContent=":root{"+e.data.vars+"}";document.documentElement.className=e.data.appearance;document.documentElement.style.colorScheme=e.data.appearance;dispatchEvent(new CustomEvent("caimex-theme",{detail:e.data.appearance}))});addEventListener("click",(e)=>{if(!e.isTrusted)return;const a=e.target.closest&&e.target.closest("a[href]");if(!a)return;e.preventDefault();if(/^https?:/.test(a.href))post({type:"link",href:a.href})},true);addEventListener("keydown",(e)=>{if(e.metaKey||e.ctrlKey)post({type:"key",key:e.key,shift:e.shiftKey})})})()</script>`

function visualDocument(html: string, vars: string, appearance: string) {
  const head = visualHead(vars, appearance)
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (tag) => `${tag}${head}`).replace(/<html\b/i, `<html class="${appearance}"`)
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (tag) => `${tag}<head>${head}</head>`)
  return `<!doctype html><html class="${appearance}"><head>${head}</head><body>${html}</body></html>`
}

// Kept for this run only; a thread re-stages its visuals when it is opened again.
const visuals = new Map<string, string>()
const MAX_VISUALS = 200

function serveVisual(key: string) {
  const page = visuals.get(key)
  if (!page) return new Response("Not found", { status: 404 })
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": VISUAL_POLICY,
      "cache-control": "no-store",
    },
  })
}

export function stageVisual(input: unknown) {
  const { html, vars, appearance } = (input ?? {}) as { html?: unknown; vars?: unknown; appearance?: unknown }
  if (typeof html !== "string" || html.length > 400_000) throw new Error("Bad visual")
  const look = appearance === "light" ? "light" : "dark"
  // Only "name: value;" pairs of custom properties get into the style block.
  const safeVars = typeof vars === "string" ? vars.replace(/[<>{}]/g, "") : ""
  const page = visualDocument(html, safeVars, look)
  const key = createHash("sha256").update(page).digest("hex").slice(0, 32)
  visuals.delete(key)
  visuals.set(key, page)
  while (visuals.size > MAX_VISUALS) visuals.delete(visuals.keys().next().value!)
  return `${PREVIEW}://visual/${key}`
}

// ---------------------------------------------------------------------------
// Agent portraits, made with an image model in the agent editor. Kept beside the
// service's config (one file per agent) so they belong to the person, not this window.

const avatarsDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex", "avatars")
const AGENT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const AVATAR_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" }
const avatarFile = (id: string) =>
  Object.keys(AVATAR_TYPES)
    .map((extension) => join(avatarsDir(), `${id}.${extension}`))
    .find((path) => existsSync(path))

function serveAvatar(id: string) {
  const path = AGENT_ID.test(id) ? avatarFile(id) : undefined
  if (!path) return new Response("Not found", { status: 404 })
  return new Response(readFileSync(path), {
    headers: { "content-type": AVATAR_TYPES[extname(path).slice(1)], "cache-control": "no-store" },
  })
}

function removeAvatar(id: string) {
  for (const extension of Object.keys(AVATAR_TYPES)) rmSync(join(avatarsDir(), `${id}.${extension}`), { force: true })
}

export const previewURL = (path: string) => `${PREVIEW}://file${encodeURI(path)}`

const memoryDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "caimex", "memory")
const MEMORY = ["user", "notes", "project"] as const
const MEMORY_LIMITS = { user: 1500, notes: 2500, project: 2500 } as const

export function projectMemoryFile(directory: string) {
  const resolved = resolve(directory)
  const canonical = resolved.replace(/[\\/]+$/, "") || resolved
  const hash = createHash("sha256").update(canonical).digest("hex").slice(0, 16)
  return join(memoryDir(), "projects", `${hash}.md`)
}

function readMemoryEntries(file: string) {
  if (!existsSync(file)) return []
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean)
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "image"

export function registerStudio() {
  ipcMain.handle("visual:stage", (_event, input: unknown) => stageVisual(input))
  // Returns the portrait's version, which the window keeps to show the new one.
  ipcMain.handle("avatars:save", (_event, input: unknown) => {
    const { id, data, mime } = (input ?? {}) as { id?: unknown; data?: unknown; mime?: unknown }
    if (typeof id !== "string" || !AGENT_ID.test(id)) throw new Error("Bad agent id")
    if (typeof data !== "string" || data.length > 20 * 1024 * 1024) throw new Error("Bad image")
    const extension = mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"
    mkdirSync(avatarsDir(), { recursive: true })
    removeAvatar(id)
    writeFileSync(join(avatarsDir(), `${id}.${extension}`), Buffer.from(data, "base64"))
    return String(Date.now())
  })
  ipcMain.handle("avatars:remove", (_event, id: unknown) => {
    if (typeof id === "string" && AGENT_ID.test(id)) removeAvatar(id)
  })
  ipcMain.handle("preview:allow", (_event, directory: unknown) => {
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) return false
    return allow(directory)
  })

  // Generated images land in the thread's own folder, under images/, named for what
  // they show. Returns where each one went.
  ipcMain.handle("studio:saveImages", (_event, input: unknown) => {
    const { directory, prompt, images } = (input ?? {}) as {
      directory?: unknown
      prompt?: unknown
      images?: { data?: unknown; mime?: unknown }[]
    }
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) throw new Error("No folder")
    if (!Array.isArray(images)) throw new Error("No images")
    const folder = join(directory, "images")
    mkdirSync(folder, { recursive: true })
    allow(directory)
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)
    return images.map((image, index) => {
      if (typeof image.data !== "string") throw new Error("Bad image")
      const extension = image.mime === "image/jpeg" ? "jpg" : image.mime === "image/webp" ? "webp" : "png"
      const name = `${stamp}-${slug(typeof prompt === "string" ? prompt : "image")}${images.length > 1 ? `-${index + 1}` : ""}.${extension}`
      const path = join(folder, name)
      writeFileSync(path, Buffer.from(image.data, "base64"))
      return path
    })
  })

  // A text file the app writes beside the thread's work (a call transcript).
  ipcMain.handle("studio:saveText", (_event, input: unknown) => {
    const { directory, name, text } = (input ?? {}) as { directory?: unknown; name?: unknown; text?: unknown }
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) throw new Error("No folder")
    if (typeof name !== "string" || !/^[\w-]+(\/[\w.-]+)?\.(md|html)$/.test(name) || typeof text !== "string")
      throw new Error("Bad file")
    const path = join(directory, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
    allow(directory)
    return path
  })

  // An image on disk as base64, to send back to the image model as a reference.
  ipcMain.handle("studio:readImage", (_event, path: unknown) => {
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (statSync(path).size > 20 * 1024 * 1024) throw new Error("That image is too large to edit")
    const extension = extname(path).toLowerCase()
    const mime =
      extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : extension === ".webp" ? "image/webp" : "image/png"
    return { data: readFileSync(path).toString("base64"), mime, name: basename(path) }
  })

  // What the gateway says about its image models: who makes each one, what a picture
  // costs and whether it can change an existing one. The service lists the models but
  // keeps only per-token prices, so the studio asks the gateway's public list (no key
  // needed) for the rest. Kept for ten minutes; an unreachable gateway gives none.
  ipcMain.handle("studio:imageCatalog", async () => {
    if (catalog && Date.now() - catalog.at < 10 * 60_000) return catalog.list
    const base = (process.env.CAIMEX_API_BASE_URL ?? "https://api.caimex.ai/v1").replace(/\/+$/, "")
    try {
      const response = await net.fetch(`${base}/models?kind=image`, {
        headers: { accept: "application/json", "user-agent": "caimex-code" },
      })
      if (!response.ok) return catalog?.list ?? []
      const body = (await response.json()) as { data?: GatewayImageModel[] }
      const list = (body.data ?? []).map((model) => ({
        id: model.id,
        maker: model.owned_by,
        perImage: Number(model.pricing?.image_per_unit) || undefined,
        edits: !!model.capabilities?.includes("image-edit"),
        featured: !!model.featured,
      }))
      catalog = { at: Date.now(), list }
      return list
    } catch {
      return catalog?.list ?? []
    }
  })

  // A picture the assistant made in a chat may be saved outside the chat's folder (the
  // service's temp folder): the preview may show that one file, and nothing beside it.
  ipcMain.handle("studio:allowImage", (_event, path: unknown) => {
    if (typeof path !== "string" || !isAbsolute(path) || !MEDIA.test(path)) return false
    if (!existsSync(path)) return false
    return allow(path)
  })

  // A chat's pictures belong in its folder (images/), where Made, Artifacts and the
  // studio find them; the service's image tool saves to a temp folder unless told
  // otherwise. Copies one in once (a second call finds it there) and returns where it is.
  ipcMain.handle("studio:keepImage", (_event, input: unknown) => {
    const { directory, path } = (input ?? {}) as { directory?: unknown; path?: unknown }
    if (typeof directory !== "string" || !isAbsolute(directory) || !existsSync(directory)) throw new Error("No folder")
    if (typeof path !== "string" || !isAbsolute(path) || !MEDIA.test(path) || !existsSync(path))
      throw new Error("No picture")
    allow(directory)
    if (inside(resolve(path), resolve(directory))) return path
    const folder = join(directory, VIDEO.test(path) ? "videos" : "images")
    mkdirSync(folder, { recursive: true })
    const kept = join(folder, basename(path))
    if (!existsSync(kept)) copyFileSync(path, kept)
    return kept
  })

  // One picture from a thread's folder: onto the clipboard, saved elsewhere, or to the Trash.
  const picture = (path: unknown) => {
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (!PICTURE.test(path)) throw new Error("Not an image")
    return path
  }
  // Saving a copy elsewhere works for videos too.
  const media = (path: unknown) => {
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (!MEDIA.test(path)) throw new Error("Not a picture or video")
    return path
  }
  // Always as PNG, which every app pastes; a JPEG or WebP is converted on the way.
  ipcMain.handle("studio:copyImage", async (_event, path: unknown) => {
    const image = nativeImage.createFromPath(picture(path))
    if (image.isEmpty()) throw new Error("That image can't be copied")
    const png = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" })
    await clipboard.write([new ClipboardItem({ "image/png": png })])
  })
  ipcMain.handle("studio:saveImageAs", async (event, path: unknown) => {
    const source = media(path)
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = { defaultPath: join(homedir(), "Downloads", basename(source)) }
    const choice = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
    if (choice.canceled || !choice.filePath) return undefined
    copyFileSync(source, choice.filePath)
    return choice.filePath
  })
  ipcMain.handle("studio:trashImage", async (_event, path: unknown) => {
    await shell.trashItem(picture(path))
  })

  // A design to PNG or PDF, rendered off-screen at its own size.
  ipcMain.handle("studio:export", async (_event, input: unknown) => {
    const { path, format, width, height } = (input ?? {}) as {
      path?: unknown
      format?: unknown
      width?: unknown
      height?: unknown
    }
    if (typeof path !== "string" || !servable(path) || !existsSync(path)) throw new Error("Not available")
    if (format !== "png" && format !== "pdf") throw new Error("Unknown format")
    const w = typeof width === "number" && width > 0 ? Math.min(Math.round(width), 4000) : 1280
    const h = typeof height === "number" && height > 0 ? Math.min(Math.round(height), 6000) : 800
    const view = new BrowserWindow({
      show: false,
      width: w,
      height: h,
      useContentSize: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    try {
      await view.loadURL(previewURL(path))
      // Fonts and pictures from the web settle a moment after load.
      await new Promise((done) => setTimeout(done, 900))
      const target = join(dirname(path), `${basename(path, extname(path))}.${format}`)
      if (format === "pdf") {
        const pdf = await view.webContents.printToPDF({
          printBackground: true,
          preferCSSPageSize: true,
          pageSize: { width: w / 96, height: h / 96 },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
        })
        writeFileSync(target, pdf)
      } else {
        const full = (await view.webContents.executeJavaScript(
          "({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight })",
        )) as { w: number; h: number }
        view.setContentSize(Math.min(Math.max(w, full.w), 4000), Math.min(Math.max(h, full.h), 6000))
        await new Promise((done) => setTimeout(done, 200))
        const image = await view.webContents.capturePage()
        writeFileSync(target, image.toPNG())
      }
      return target
    } finally {
      view.destroy()
    }
  })

  ipcMain.handle("memory:read", (_event, directory?: unknown) => {
    const dir = typeof directory === "string" && directory.trim() ? directory : undefined
    return {
      on: !existsSync(join(memoryDir(), "off")),
      stores: {
        user: readMemoryEntries(join(memoryDir(), "user.md")),
        notes: readMemoryEntries(join(memoryDir(), "notes.md")),
        ...(dir ? { project: readMemoryEntries(projectMemoryFile(dir)) } : {}),
      },
      limits: MEMORY_LIMITS,
    }
  })
  ipcMain.handle("memory:write", (_event, store: unknown, entries: unknown, directory?: unknown) => {
    if (!MEMORY.includes(store as (typeof MEMORY)[number]) || !Array.isArray(entries)) throw new Error("Bad memory")
    const dir = typeof directory === "string" && directory.trim() ? directory : undefined
    if (store === "project" && !dir) throw new Error("Missing directory for project memory")
    const title =
      store === "user"
        ? "About the person you work with"
        : store === "project"
          ? "Notes about this folder and project"
          : "Your own notes about their setup and how they like things done"
    const clean = entries
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.replace(/\s+/g, " ").trim())
      .filter(Boolean)
    const file = store === "project" ? projectMemoryFile(dir!) : join(memoryDir(), `${store}.md`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `# ${title}\n\n${clean.map((entry) => `- ${entry}`).join("\n")}\n`)
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send("memory:changed")
  })
  // The work plugin's journal of what it learned on its own (caimex-work/src/learn.ts).
  ipcMain.handle("memory:learned", (_event, sessionID: unknown) => {
    const file = join(memoryDir(), "learned.jsonl")
    if (typeof sessionID !== "string" || !existsSync(file)) return []
    return readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line) => {
        try {
          const entry = JSON.parse(line) as { sessionID?: string }
          return entry.sessionID === sessionID ? [entry] : []
        } catch {
          return []
        }
      })
  })
  // Memory changes from anywhere (the plugin, the person, another window) reach every open view.
  const projectsMemoryDir = join(memoryDir(), "projects")
  mkdirSync(projectsMemoryDir, { recursive: true })
  let changed: ReturnType<typeof setTimeout> | undefined
  const notifyMemoryChanged = () => {
    clearTimeout(changed)
    changed = setTimeout(() => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send("memory:changed")
    }, 150)
  }
  watch(memoryDir(), notifyMemoryChanged)
  watch(projectsMemoryDir, notifyMemoryChanged)
  ipcMain.handle("memory:switch", (_event, on: unknown) => {
    mkdirSync(memoryDir(), { recursive: true })
    const off = join(memoryDir(), "off")
    if (on) rmSync(off, { force: true })
    else writeFileSync(off, "Memory is switched off. Delete this file to switch it on again.\n")
  })

  // A skill the agent wrote for itself, removed at the person's request. Only learned
  // skills (a folder the plugin writes to) can go; shipped ones stay.
  ipcMain.handle("skills:removeLearned", (_event, path: unknown) => {
    const root = join(process.env.CAIMEX_WORK_ROOT || join(homedir(), "Caimex Work"), ".skills")
    if (typeof path !== "string" || !inside(resolve(path), root) || extname(path) !== ".md")
      throw new Error("Not a learned skill")
    rmSync(path, { force: true })
  })
}
