import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import type { Api, Model, ModelRef } from "../api"
import { Icon } from "../icons"
import { previewURL } from "./made"
import { keys } from "../keys"

// The image studio, after CAIMEx Image on the web: make a picture, then keep working on
// the one on stage. Everything made is saved in the thread's own folder (images/), so
// the assistant can use it in a design or a report, and it shows up under Made.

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
const ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16"]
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

// Readable lettering is the one thing only some models do well.
const wantsText = (prompt: string) =>
  /["“”]|\b(text|words?|says|title|headline|caption|logo|label|sign)\b/i.test(prompt)
export function pick(models: Model[], prompt: string): ModelRef | undefined {
  // In order of preference; the first pattern any model matches wins.
  const order = wantsText(prompt)
    ? [/^gpt-image-2$/, /^chatgpt-image/, /^gpt-image/]
    : [/^gpt-image-2$/, /^gpt-image-1\.5$/, /^gpt-image/, /flux/]
  const model = order.map((pattern) => models.find((item) => pattern.test(item.id))).find(Boolean) ?? models[0]
  return model && { id: model.id, providerID: model.providerID }
}

export function ImageStudio(props: { api: Api; directory: string; start?: string; onClose: () => void }) {
  const [models] = createResource(async () => imageModels(await props.api.imageModels().catch(() => [])))
  const available = () => (models.error ? [] : (models.latest ?? []))
  const [chosen, setChosen] = createSignal<string>("auto")
  const [mode, setMode] = createSignal<"create" | "edit">(props.start ? "edit" : "create")
  const [prompt, setPrompt] = createSignal("")
  const [style, setStyle] = createSignal("none")
  const [aspect, setAspect] = createSignal("1:1")
  const [count, setCount] = createSignal(1)
  const [stage, setStage] = createSignal<string | undefined>(props.start)
  const [fresh, setFresh] = createSignal<string[]>([])
  const [busy, setBusy] = createSignal<"generate" | "improve">()
  const [error, setError] = createSignal<string>()
  const [history, { refetch }] = createResource(async () => {
    await window.caimex.studio.allow(props.directory)
    const entries = await props.api.listDir(props.directory, "images").catch(() => [])
    return entries
      .filter((entry) => entry.type === "file" && /\.(png|jpe?g|webp|gif)$/i.test(entry.path))
      .map((entry) => `${props.directory}/${entry.path}`)
      .sort((a, b) => b.localeCompare(a))
  })
  const strip = createMemo(() => [...new Set([...fresh(), ...(history.latest ?? [])])])

  const model = () =>
    chosen() === "auto"
      ? pick(available(), prompt())
      : available()
          .filter((item) => `${item.providerID}/${item.id}` === chosen())
          .map((item) => ({ id: item.id, providerID: item.providerID }))[0]

  async function generate(text = prompt()) {
    const ref = model()
    if (!text.trim() || !ref) return
    setBusy("generate")
    setError(undefined)
    try {
      const suffix = STYLES.find((item) => item.id === style())?.suffix
      const reference = mode() === "edit" && stage() ? [await window.caimex.studio.readImage(stage()!)] : undefined
      const result = await props.api.generateImage({
        model: ref,
        prompt: suffix ? `${text.trim()}. Style: ${suffix}.` : text.trim(),
        n: count(),
        aspect: aspect(),
        images: reference,
      })
      if (!result.images.length) throw new Error("The model sent nothing back. Try again or pick another model.")
      const paths = await window.caimex.studio.saveImages({
        directory: props.directory,
        prompt: text,
        images: result.images,
      })
      setFresh([...paths, ...fresh()])
      setStage(paths[0])
      setMode("edit")
      void refetch()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(undefined)
    }
  }

  async function improve() {
    if (!prompt().trim()) return
    setBusy("improve")
    try {
      const text = await props.api.generateText(
        `Rewrite this ${mode() === "edit" ? "image edit instruction" : "image prompt"} so an image model gets it right: concrete subject, setting, composition, light and mood, in one or two sentences. Keep the person's intent; add nothing they would not want. Reply with the prompt only.\n\n${prompt()}`,
      )
      if (text.trim()) setPrompt(text.trim().replace(/^["']|["']$/g, ""))
    } catch {
      // The original prompt stands.
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog image-studio"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && props.onClose()}
      >
        <div class="is-stage">
          <Show
            when={stage()}
            fallback={
              <div class="is-empty">
                <Icon name="image" size={28} />
                <p>Describe a picture and it appears here. Everything you make is saved in this chat's folder.</p>
              </div>
            }
          >
            <img src={previewURL(stage()!)} alt="" />
          </Show>
          <Show when={busy() === "generate"}>
            <div class="is-busy">
              <span class="pulse" /> Making {count() > 1 ? `${count()} images` : "the image"}…
            </div>
          </Show>
          <Show when={strip().length}>
            <div class="is-strip">
              <For each={strip()}>
                {(path) => (
                  <button
                    classList={{ current: path === stage() }}
                    title={path.split("/").at(-1)}
                    onClick={() => {
                      setStage(path)
                      setMode("edit")
                    }}
                  >
                    <img src={previewURL(path)} alt="" loading="lazy" />
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
        <div class="is-controls">
          <header>
            <div class="filters" role="tablist">
              <button role="tab" aria-selected={mode() === "create"} onClick={() => setMode("create")}>
                Create
              </button>
              <button
                role="tab"
                aria-selected={mode() === "edit"}
                disabled={!stage()}
                title={stage() ? "Change the picture on stage" : "Make or pick a picture first"}
                onClick={() => setMode("edit")}
              >
                Edit
              </button>
            </div>
            <button class="ghost" title="Close" onClick={props.onClose}>
              <Icon name="close" size={14} />
            </button>
          </header>
          <Show
            when={available().length || models.loading}
            fallback={
              <p class="lib-hint">
                This background service offers no image models. They come with the newer Caimex service that this app
                bundles; the installed one doesn't list them yet.
              </p>
            }
          >
            <textarea
              class="field is-prompt"
              placeholder={mode() === "edit" ? "What should change?" : "What should the picture show?"}
              value={prompt()}
              onInput={(event) => setPrompt(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void generate()
              }}
            />
            <div class="is-row">
              <button class="ghost" disabled={!!busy() || !prompt().trim()} onClick={() => void improve()}>
                <Icon name="spark" size={13} />
                {busy() === "improve" ? "Improving…" : "Improve my prompt"}
              </button>
            </div>
            <Show when={mode() === "edit"}>
              <h4>Quick edits</h4>
              <div class="tweaks">
                <For each={QUICK}>
                  {([label, instruction]) => (
                    <button class="chip" disabled={!!busy()} onClick={() => void generate(instruction)}>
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
                  <button classList={{ current: style() === item.id }} onClick={() => setStyle(item.id)}>
                    {item.label}
                  </button>
                )}
              </For>
            </div>
            <h4>Shape and number</h4>
            <div class="is-row">
              <div class="filters">
                <For each={ASPECTS}>
                  {(item) => (
                    <button aria-selected={aspect() === item} onClick={() => setAspect(item)}>
                      {item}
                    </button>
                  )}
                </For>
              </div>
              <div class="filters">
                <For each={[1, 2, 4]}>
                  {(item) => (
                    <button aria-selected={count() === item} onClick={() => setCount(item)}>
                      {item}
                    </button>
                  )}
                </For>
              </div>
            </div>
            <h4>Model</h4>
            <select class="field" value={chosen()} onChange={(event) => setChosen(event.currentTarget.value)}>
              <option value="auto">Pick for me ({model()?.id ?? "…"})</option>
              <For each={available()}>
                {(item) => <option value={`${item.providerID}/${item.id}`}>{item.id}</option>}
              </For>
            </select>
            <Show when={error()}>
              <p class="lib-error">{error()}</p>
            </Show>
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
    </div>
  )
}
