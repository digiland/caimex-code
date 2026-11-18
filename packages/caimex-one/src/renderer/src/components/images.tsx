import { createMemo, createResource, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import type { Api, ImageCatalogEntry, Model, ModelRef } from "../api"
import { Icon } from "../icons"
import { keys, local } from "../keys"
import { previewURL } from "../preview"
import { Menu, type MenuItem } from "./menu"

// The image studio, after CAIMEx Image on the web: make a picture, then keep working on
// the one on stage. Everything made is saved in the thread's own folder (images/), so
// the assistant can use it in a design or a report, and it shows up under Made.
//
// The picture is the page: the prompt sits under it, the settings in a slim column
// beside it. The gateway's own list (main/studio.ts) says who makes each model and
// which can change an existing picture.

const STYLES: { id: string; label: string; suffix: string }[] = [
  { id: "none", label: "As written", suffix: "" },
  { id: "photo", label: "Photo", suffix: "photorealistic, natural light, sharp detail, shot on a 35mm lens" },
  { id: "studio", label: "Studio", suffix: "studio product photography, seamless backdrop, softbox lighting" },
  { id: "cinematic", label: "Cinematic", suffix: "cinematic still, anamorphic, dramatic lighting, film grain" },
  { id: "editorial", label: "Editorial", suffix: "editorial magazine photography, considered composition" },
  { id: "illustration", label: "Illustration", suffix: "clean flat illustration, bold shapes, limited palette" },
  { id: "watercolor", label: "Watercolour", suffix: "loose watercolour painting on textured paper" },
  { id: "render", label: "3D render", suffix: "high-quality 3D render, soft global illumination" },
  { id: "isometric", label: "Isometric", suffix: "isometric illustration, tidy geometry, soft shadows" },
  { id: "blueprint", label: "Blueprint", suffix: "technical blueprint drawing, white lines on blue" },
  { id: "noir", label: "Noir", suffix: "black and white film noir, deep shadows, high contrast" },
  { id: "neon", label: "Neon", suffix: "neon-lit night scene, vivid magenta and cyan glow" },
  { id: "vintage", label: "Vintage", suffix: "vintage 1970s photograph, faded colour, warm cast" },
  { id: "anime", label: "Anime", suffix: "anime key art, crisp line work, cel shading" },
  { id: "oil", label: "Oil paint", suffix: "oil painting, visible brush strokes, rich colour" },
  { id: "minimal", label: "Minimal", suffix: "minimalist composition, lots of negative space, muted palette" },
]
const ASPECTS: { id: string; w: number; h: number }[] = [
  { id: "1:1", w: 1, h: 1 },
  { id: "4:3", w: 4, h: 3 },
  { id: "3:4", w: 3, h: 4 },
  { id: "16:9", w: 16, h: 9 },
  { id: "9:16", w: 9, h: 16 },
]
const QUICK = [
  [
    "Plain background",
    "Replace the background with a clean, plain studio background. Keep the subject exactly as it is.",
  ],
  ["Sharpen detail", "Make it crisper and more detailed without changing the content or composition."],
  ["Relight", "Relight it with soft, flattering light from the side. Keep everything else the same."],
  ["Declutter", "Remove distracting clutter from the scene. Keep the main subject untouched."],
  ["Widen the frame", "Extend the scene outward to show more of the surroundings, keeping the subject centred."],
  ["Make it pop", "Boost colour and contrast so it reads well at small sizes. Keep the content the same."],
] as const

export const imageModels = (models: Model[]) =>
  models.filter((model) => model.type === "image" || model.capabilities?.output?.includes("image"))

// ---- naming and pricing ----------------------------------------------------------------

const MAKERS: Record<string, string> = { openai: "OpenAI", google: "Google", caimex: "Caimex", anthropic: "Anthropic" }
const makerName = (maker: string) => MAKERS[maker.toLowerCase()] ?? maker

// "gpt-image-2" → "GPT Image 2", "gemini-3-pro-image" → "Gemini 3 Pro Image".
export function modelName(id: string) {
  if (id === "chatgpt-image-latest") return "ChatGPT Image (latest)"
  return id
    .split("-")
    .map((word) => (/^(gpt|ai)$/i.test(word) ? word.toUpperCase() : /^\d/.test(word) ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join(" ")
}

// A dated snapshot ("gpt-image-2-2026-04-21") is the same model as its plain name; only
// the plain one is offered when both are listed.
const DATED = /-\d{4}-\d{2}-\d{2}$/
const undated = (models: Model[]) =>
  models.filter((model) => !DATED.test(model.id) || !models.some((other) => other.id === model.id.replace(DATED, "")))


// ---- choosing a model --------------------------------------------------------------------

// Flux is the default picture model (as in the service's image tool, caimex.ts); the
// others are fallbacks, in order, for when it isn't offered or can't do the job.
const PREFERENCE = [/^flux-3-image-klein$/, /flux/, /^gpt-image-2$/, /^gpt-image-1\.5$/, /^gpt-image/]
export function pick(models: Model[], _prompt: string, canEdit?: (model: Model) => boolean): ModelRef | undefined {
  // Changing a picture needs a model that takes one in; any will do for a new one.
  const usable = canEdit ? models.filter(canEdit) : models
  const model = PREFERENCE.map((pattern) => usable.find((item) => pattern.test(item.id))).find(Boolean) ?? usable[0]
  return model && { id: model.id, providerID: model.providerID }
}

const key = (model: ModelRef) => `${model.providerID}/${model.id}`

export function ImageStudio(props: {
  api: Api
  directory: string
  start?: string
  signedIn: () => boolean | undefined
  version: () => string | undefined
  onSignIn: () => void
  onUse: (path: string) => void
  onClose: () => void
}) {
  const [models] = createResource(async () => imageModels(await props.api.imageModels().catch(() => [])))
  const [catalog] = createResource(() => window.caimex.studio.imageCatalog().catch(() => [] as ImageCatalogEntry[]))
  const available = () => (models.error ? [] : (models.latest ?? []))
  const info = (model: ModelRef | undefined) =>
    model && model.providerID === "caimex" ? catalog.latest?.find((entry) => entry.id === model.id) : undefined
  // A model the gateway says can't take a picture in is not offered for edits. Models
  // from other accounts (OpenAI's own) aren't in its list and are trusted to.
  const canEdit = (model: Model) => info(model)?.edits ?? true

  const [chosen, setChosen] = createSignal<string>("auto")
  const [mode, setMode] = createSignal<"create" | "edit">(props.start ? "edit" : "create")
  const [prompt, setPrompt] = createSignal("")
  const [style, setStyle] = createSignal("none")
  const [aspect, setAspect] = createSignal("1:1")
  const [count, setCount] = createSignal(1)
  const [stage, setStage] = createSignal<string | undefined>(props.start)
  // The pictures of the last run, shown together until one is picked.
  const [batch, setBatch] = createSignal<string[]>([])
  const [grid, setGrid] = createSignal(false)
  const [fresh, setFresh] = createSignal<string[]>([])
  const [gone, setGone] = createSignal<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = createSignal<"generate" | "improve">()
  const [error, setError] = createSignal<string>()
  const [note, setNote] = createSignal<string>()
  let noteTimer: ReturnType<typeof setTimeout> | undefined
  const say = (text: string) => {
    setNote(text)
    clearTimeout(noteTimer)
    noteTimer = setTimeout(() => setNote(undefined), 5000)
  }
  let running: AbortController | undefined
  onCleanup(() => {
    running?.abort()
    clearTimeout(noteTimer)
  })

  const [history, { refetch }] = createResource(async () => {
    await window.caimex.studio.allow(props.directory)
    const entries = await props.api.listDir(props.directory, "images").catch(() => [])
    return entries
      .filter((entry) => entry.type === "file" && /\.(png|jpe?g|webp|gif)$/i.test(entry.path))
      .map((entry) => `${props.directory}/${entry.path}`)
      .sort((a, b) => b.localeCompare(a))
  })
  const strip = createMemo(() => [...new Set([...fresh(), ...(history.latest ?? [])])].filter((path) => !gone().has(path)))

  const offered = createMemo(() => undated(available()))
  const model = (): ModelRef | undefined => {
    if (chosen() !== "auto") {
      const found = offered().find((item) => key(item) === chosen())
      if (found) return { id: found.id, providerID: found.providerID }
    }
    return pick(offered(), prompt(), mode() === "edit" ? canEdit : undefined)
  }
  const current = () => offered().find((item) => model() && key(item) === key(model()!))
  // A model picked by hand that can't take the picture in makes a new one instead.
  const editUnsupported = () => mode() === "edit" && chosen() !== "auto" && current() && !canEdit(current()!)

  const menuItems = createMemo<MenuItem[]>(() => [
    {
      id: "auto",
      label: "Pick for me",
      detail: "Flux, or the best model that can do the job when Flux can't",
      checked: chosen() === "auto",
    },
    ...offered()
      .map((item) => {
        const entry = info(item)
        return {
          id: key(item),
          label: modelName(item.id),
          detail: entry && !entry.edits ? "Makes new pictures only" : undefined,
          group: makerName(entry?.maker ?? item.providerID),
          checked: chosen() === key(item),
        }
      })
      .sort((a, b) => a.group.localeCompare(b.group)),
  ])

  // Signed out, Caimex's models are still listed (the gateway's list is public) but
  // can't be used; another account's models (OpenAI's own) still can.
  const needsSignIn = () => props.signedIn() === false && model()?.providerID === "caimex"

  // What stands in for the studio when it can't make anything yet.
  const blocked = (): "loading" | "signin" | "update" | undefined => {
    if (models.loading && !models.latest) return "loading"
    if (offered().length) return undefined
    if (props.signedIn() === false) return "signin"
    return "update"
  }

  async function generate(text = prompt()) {
    const ref = model()
    if (!text.trim() || !ref || busy()) return
    const controller = new AbortController()
    running = controller
    setBusy("generate")
    setError(undefined)
    try {
      const suffix = STYLES.find((item) => item.id === style())?.suffix
      const reference =
        mode() === "edit" && stage() && !editUnsupported() ? [await window.caimex.studio.readImage(stage()!)] : undefined
      const result = await props.api.generateImage(
        {
          model: ref,
          prompt: suffix ? `${text.trim()}. Style: ${suffix}.` : text.trim(),
          n: count(),
          aspect: aspect(),
          images: reference,
        },
        controller.signal,
      )
      if (!result.images.length) throw new Error("The model sent nothing back. Try again, or pick another model.")
      const paths = await window.caimex.studio.saveImages({
        directory: props.directory,
        prompt: text,
        images: result.images,
      })
      setFresh([...paths, ...fresh()])
      setBatch(paths)
      setGrid(paths.length > 1)
      setStage(paths[0])
      setMode("edit")
      say(`Made ${paths.length > 1 ? `${paths.length} pictures` : "it"}. Saved in this chat's images folder.`)
      void refetch()
    } catch (failure) {
      if (controller.signal.aborted) say("Stopped waiting. The model may still finish, and charge for it.")
      else setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      if (running === controller) running = undefined
      setBusy(undefined)
    }
  }

  async function improve() {
    if (!prompt().trim() || busy()) return
    setBusy("improve")
    try {
      const text = await props.api.generateText(
        `Rewrite this ${mode() === "edit" ? "image edit instruction" : "image prompt"} so an image model gets it right: concrete subject, setting, composition, light and mood, in one or two sentences. Keep the person's intent; add nothing they would not want. Reply with the prompt only.\n\n${prompt()}`,
      )
      if (text.trim()) setPrompt(text.trim().replace(/^["']|["']$/g, ""))
    } catch {
      say("Couldn't improve it just now; your words are unchanged.")
    } finally {
      setBusy(undefined)
    }
  }

  // ---- what can be done with the picture on stage -----------------------------------------
  const act = async (run: () => Promise<unknown>, done?: string) => {
    try {
      await run()
      if (done) say(done)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  const copy = (path: string) => act(() => window.caimex.studio.copyImage(path), "Copied. Paste it anywhere.")
  const saveAs = (path: string) =>
    act(async () => {
      const where = await window.caimex.studio.saveImageAs(path)
      if (where) say(`Saved to ${where.split(/[\\/]/).slice(-2).join("/")}`)
    })
  const trash = (path: string) =>
    act(async () => {
      await window.caimex.studio.trashImage(path)
      setGone(new Set([...gone(), path]))
      setBatch(batch().filter((item) => item !== path))
      if (stage() === path) {
        const next = strip()[0]
        setStage(next)
        if (!next) setMode("create")
      }
    }, local("Moved to the Trash."))
  const relative = (path: string) => (path.startsWith(props.directory + "/") ? path.slice(props.directory.length + 1) : path)

  const shape = () => ASPECTS.find((item) => item.id === aspect()) ?? ASPECTS[0]!

  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog image-studio"
        role="dialog"
        aria-label="Image studio"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          // While a picture is being made, Esc stops waiting rather than closing; the app
          // closes the studio on Esc otherwise (app.tsx), and an open menu keeps its own.
          if (event.key !== "Escape" || busy() !== "generate") return
          event.stopPropagation()
          running?.abort()
        }}
      >
        <section class="is-main">
          <header class="is-top">
            <div class="is-title">
              <Icon name="image" size={15} />
              <span>Image studio</span>
            </div>
            <Show when={stage() && !grid() && !blocked()}>
              <div class="is-actions">
                <button
                  class="ghost"
                  title="Put it in this chat's message box, to use in what you ask next"
                  onClick={() => {
                    props.onUse(relative(stage()!))
                    props.onClose()
                  }}
                >
                  <Icon name="chat" size={14} />
                  Use in chat
                </button>
                <button class="ghost" title="Copy the picture" onClick={() => void copy(stage()!)}>
                  <Icon name="copy" size={14} />
                </button>
                <button class="ghost" title="Save a copy somewhere else" onClick={() => void saveAs(stage()!)}>
                  <Icon name="download" size={14} />
                </button>
                <button
                  class="ghost"
                  title={local("Show in Finder")}
                  onClick={() => void window.caimex.reveal(stage()!)}
                >
                  <Icon name="folder" size={14} />
                </button>
                <button class="ghost danger" title={local("Move to the Trash")} onClick={() => void trash(stage()!)}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </Show>
            <button class="ghost" title="Close (Esc)" onClick={props.onClose}>
              <Icon name="close" size={14} />
            </button>
          </header>

          <div class="is-stage">
            <Switch>
              <Match when={blocked() === "loading"}>
                <div class="is-state">
                  <div class="is-skeleton" style={{ "aspect-ratio": `${shape().w} / ${shape().h}` }} />
                  <p>Finding image models…</p>
                </div>
              </Match>
              <Match when={blocked() === "signin"}>
                <div class="is-state">
                  <div class="is-state-icon">
                    <Icon name="person" size={22} />
                  </div>
                  <h2>Sign in to make images</h2>
                  <p>
                    Pictures are made with your Caimex account's image models: GPT Image, Gemini and Flux.
                  </p>
                  <button class="button primary" onClick={props.onSignIn}>
                    Sign in to Caimex
                  </button>
                </div>
              </Match>
              <Match when={blocked() === "update"}>
                <div class="is-state">
                  <div class="is-state-icon">
                    <Icon name="download" size={22} />
                  </div>
                  <h2>Image models need a newer Caimex service</h2>
                  <p>
                    The background service here{props.version() ? ` (version ${props.version()})` : ""} doesn't list
                    the gateway's image models yet. A later version does: update it, then open the studio again.
                  </p>
                  <button
                    class="is-command"
                    title="Copy the command"
                    onClick={() => void navigator.clipboard.writeText("caimex upgrade").then(() => say("Copied."))}
                  >
                    <code>caimex upgrade</code>
                    <Icon name="copy" size={13} />
                  </button>
                  <p class="is-fine">Run it in a terminal. Your chats and pictures are kept.</p>
                </div>
              </Match>
              <Match when={grid() && batch().length > 1}>
                <div class="is-grid" classList={{ four: batch().length > 2 }}>
                  <For each={batch()}>
                    {(path, index) => (
                      <button
                        title="Work on this one"
                        onClick={() => {
                          setStage(path)
                          setGrid(false)
                        }}
                      >
                        <img src={previewURL(path)} alt={`Picture ${index() + 1}`} />
                      </button>
                    )}
                  </For>
                </div>
              </Match>
              <Match when={stage()}>
                <img class="is-picture" src={previewURL(stage()!)} alt="" />
                <Show when={batch().length > 1 && batch().includes(stage()!)}>
                  <button class="is-back" onClick={() => setGrid(true)}>
                    <Icon name="expand" size={12} />
                    All {batch().length}
                  </button>
                </Show>
              </Match>
              <Match when={true}>
                <div class="is-state">
                  <div
                    class="is-frame"
                    style={{ "aspect-ratio": `${shape().w} / ${shape().h}` }}
                    aria-hidden="true"
                  >
                    <Icon name="image" size={26} />
                  </div>
                  <p>Describe a picture below and it appears here. Everything you make is saved in this chat's folder.</p>
                </div>
              </Match>
            </Switch>
            <Show when={busy() === "generate"}>
              <div class="is-busy" role="status">
                <span class="pulse" />
                Making {count() > 1 ? `${count()} pictures` : "the picture"}…
                <button class="link-button" onClick={() => running?.abort()}>
                  Stop
                </button>
              </div>
            </Show>
            <Show when={note()}>
              <div class="is-note" role="status">
                {note()}
              </div>
            </Show>
          </div>

          <Show when={!blocked()}>
            <div class="is-compose">
              <Show when={error()}>
                <p class="is-error" role="alert">
                  {error()}
                  <button class="ghost" title="Dismiss" onClick={() => setError(undefined)}>
                    <Icon name="close" size={12} />
                  </button>
                </p>
              </Show>
              <textarea
                class="is-prompt"
                rows={2}
                placeholder={
                  mode() === "edit" ? "What should change in this picture?" : "What should the picture show?"
                }
                value={prompt()}
                onInput={(event) => setPrompt(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !needsSignIn()) void generate()
                }}
              />
              <div class="is-compose-bar">
                <button class="ghost" disabled={!!busy() || !prompt().trim()} onClick={() => void improve()}>
                  <Icon name="spark" size={13} />
                  {busy() === "improve" ? "Improving…" : "Improve my prompt"}
                </button>
                <span class="spacer" />
                <Show when={editUnsupported()}>
                  <span class="is-warn">This model makes a new picture rather than changing this one</span>
                </Show>
                <Show
                  when={!needsSignIn()}
                  fallback={
                    <>
                      <span class="is-warn">Pictures are made with your Caimex account</span>
                      <button class="button primary is-go" onClick={props.onSignIn}>
                        Sign in to make it
                      </button>
                    </>
                  }
                >
                  <button
                    class="button primary is-go"
                    disabled={!!busy() || !prompt().trim() || !model()}
                    onClick={() => void generate()}
                  >
                    {busy() === "generate" ? "Working…" : mode() === "edit" ? "Apply the change" : "Make it"}
                    <kbd>{keys("⌘↵")}</kbd>
                  </button>
                </Show>
              </div>
            </div>
          </Show>

          <Show when={strip().length}>
            <div class="is-strip" aria-label="Pictures in this chat">
              <For each={strip()}>
                {(path) => (
                  <button
                    classList={{ current: path === stage() && !grid() }}
                    title={path.split("/").at(-1)}
                    onClick={() => {
                      setStage(path)
                      setGrid(false)
                      setMode("edit")
                    }}
                  >
                    <img src={previewURL(path)} alt="" loading="lazy" />
                  </button>
                )}
              </For>
            </div>
          </Show>
        </section>

        <aside class="is-side" aria-label="Picture settings">
          <div class="filters is-modes" role="tablist">
            <button role="tab" aria-selected={mode() === "create"} onClick={() => setMode("create")}>
              New picture
            </button>
            <button
              role="tab"
              aria-selected={mode() === "edit"}
              disabled={!stage()}
              title={stage() ? "Change the picture on stage" : "Make or pick a picture first"}
              onClick={() => setMode("edit")}
            >
              Change this one
            </button>
          </div>

          <h4>Model</h4>
          <Menu
            class="is-model"
            items={menuItems()}
            onPick={setChosen}
            searchable={offered().length > 8}
            placeholder="Find a model"
            title="Which image model makes it"
            disabled={!!blocked()}
          >
            <span class="is-model-text">
              <span class="truncate">
                {chosen() === "auto" ? "Pick for me" : current() ? modelName(current()!.id) : "Pick for me"}
              </span>
              <span class="is-model-detail truncate">
                {current()
                  ? `${chosen() === "auto" ? `${modelName(current()!.id)} · ` : ""}${makerName(
                      info(current())?.maker ?? current()!.providerID,
                    )}`
                  : "No models yet"}
              </span>
            </span>
            <Icon name="chevron" size={11} class="caret" />
          </Menu>

          <Show when={mode() === "edit"}>
            <h4>Quick changes</h4>
            <div class="tweaks">
              <For each={QUICK}>
                {([label, instruction]) => (
                  <button class="chip" disabled={!!busy() || !!blocked()} onClick={() => void generate(instruction)}>
                    {label}
                  </button>
                )}
              </For>
            </div>
          </Show>

          <h4>Style</h4>
          <div class="is-styles">
            <For each={STYLES}>
              {(item) => (
                <button
                  classList={{ current: style() === item.id }}
                  aria-pressed={style() === item.id}
                  title={item.suffix || "Exactly as you describe it"}
                  onClick={() => setStyle(item.id)}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>

          <h4>Shape</h4>
          <div class="is-shapes">
            <For each={ASPECTS}>
              {(item) => (
                <button
                  aria-pressed={aspect() === item.id}
                  classList={{ current: aspect() === item.id }}
                  title={item.id}
                  onClick={() => setAspect(item.id)}
                >
                  <span
                    class="is-shape"
                    style={{ width: `${(18 * item.w) / Math.max(item.w, item.h)}px`, height: `${(18 * item.h) / Math.max(item.w, item.h)}px` }}
                  />
                  {item.id}
                </button>
              )}
            </For>
          </div>

          <h4>How many</h4>
          <div class="filters is-count">
            <For each={[1, 2, 4]}>
              {(item) => (
                <button aria-selected={count() === item} onClick={() => setCount(item)}>
                  {item}
                </button>
              )}
            </For>
          </div>
        </aside>
      </div>
    </div>
  )
}

