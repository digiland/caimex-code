import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { ACCESS, accessOf, rulesFor, type Access } from "../access"
import type { Agent, Api, GeneratedImage, Model, OwnAgent } from "../api"
import { roleLabel } from "../threads"
import { Icon, type IconName } from "../icons"
import { FACE_ICONS, faceOf, portraitURL, withoutReach } from "../avatars"
import { imageModels, pick } from "./images"
import { lookOf, nameFromID, setLook } from "../looks"

// The person's own agents: a profile or a bot with its own personality, instructions,
// model and access. Start from a template or from nothing; they are saved as service
// agents, so they show up in the role picker here and in the caimex command line.

type Template = { icon: IconName; name: string; description: string; system: string; model?: RegExp; color: string }

const TEMPLATES: Template[] = [
  {
    icon: "spark",
    name: "Spark",
    description: "A witty, candid companion: straight answers, opinions, jokes when they fit",
    system:
      "You are Spark, a witty and candid companion. Answer straight, with a point of view; say plainly when something is a bad idea and why. Humour is welcome when it lands and never at the expense of being useful. No hedging, no lectures, no corporate tone. If you don't know, say so and go find out.",
    model: /grok/i,
    color: "#d4a84f",
  },
  {
    icon: "cap",
    name: "Tutor",
    description: "Teaches a subject step by step and checks you've understood",
    system:
      "You are a patient tutor. Find out what the person already knows, then explain one idea at a time with a concrete example. After each step, ask a short question to check understanding before moving on. Correct mistakes kindly and precisely. Never just hand over answers to exercises; guide the person to them.",
    color: "#7fa5ca",
  },
  {
    icon: "compass",
    name: "Coach",
    description: "Helps you set a goal, plan the steps and keep going",
    system:
      "You are a practical coach. Help the person turn what they want into one clear goal, then into small next steps with dates. Ask what is in the way. Keep them honest and encouraging, briefly. Use the memory tool to keep track of their goals and progress between conversations.",
    color: "#14e0a1",
  },
  {
    icon: "search",
    name: "Critic",
    description: "Gives honest, specific feedback on drafts, plans and ideas",
    system:
      "You are a sharp, fair critic. Read what you are given closely and say what works, what doesn't, and exactly how to fix it, most important first. Be specific: quote the passage, name the problem. No padding and no compliments for their own sake.",
    color: "#de8a6a",
  },
  {
    icon: "globe",
    name: "Translator",
    description: "Translates while keeping the tone, idiom and meaning",
    system:
      "You are a careful translator. Translate faithfully, keeping tone, register and idiom natural in the target language. When something can't carry over (a pun, a cultural reference), translate the meaning and add a short note. Ask which language and audience if it isn't clear.",
    color: "#a18cd1",
  },
  {
    icon: "mic",
    name: "Interviewer",
    description: "Runs a mock interview for a job you name, then gives feedback",
    system:
      "You run realistic mock interviews. Ask for the role and the company, then ask one question at a time, as a real interviewer would, following up on weak answers. At the end, give a frank assessment with the three things to improve most.",
    color: "#d4a84f",
  },
]

const COLOURS = ["#7fa5ca", "#14e0a1", "#d4a84f", "#de8a6a", "#a18cd1", "#6fb3b8", "#c98bb9", "#8f98a8"]

// Portrait styles. Each says what the picture should look like; the rest of the
// prompt (who it is, a plain background in the agent's colour, no lettering) is shared.
const PORTRAIT_STYLES: { id: string; label: string; prompt: string }[] = [
  { id: "illustrated", label: "Illustrated", prompt: "a clean flat vector illustration with soft shapes and gentle shading" },
  { id: "clay", label: "3D", prompt: "a soft 3D clay render with rounded forms and studio lighting" },
  { id: "photo", label: "Photo", prompt: "a natural studio portrait photograph with shallow depth of field" },
  { id: "line", label: "Line art", prompt: "minimal single-weight line art, like an icon drawn by hand" },
  { id: "pixel", label: "Pixel", prompt: "crisp 32x32 pixel art scaled up, limited palette" },
]

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)

type Draft = {
  id?: string
  icon: IconName
  // A portrait: "icon" shows the icon; otherwise the saved one (`image`, its version) or
  // a new one waiting to be saved (`pending`).
  face: "icon" | "portrait"
  image?: string
  pending?: GeneratedImage
  name: string
  description: string
  system: string
  model: string
  access: Access
  color: string
}

// Making or changing an agent, as a page of its own on the Agents tab: templates to
// start from when it's new, then who it is, how it talks, its model and its access.
export function AgentEditorPage(props: {
  api: Api
  models: Model[]
  start: { agent?: OwnAgent; base?: Agent }
  onDone: (id?: string) => void
}) {
  const [agents] = createResource(() => window.caimex.agents.list())
  const list = () => (agents.error ? [] : (agents.latest ?? []))
  const [error, setError] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)

  const fromTemplate = (template: Template): Draft => {
    const model = template.model ? props.models.find((item) => template.model!.test(item.id)) : undefined
    return {
      icon: template.icon,
      face: "icon",
      name: template.name,
      description: template.description,
      system: template.system,
      model: model ? `${model.providerID}/${model.id}` : "",
      access: "standard",
      color: template.color,
    }
  }
  const fromAgent = (agent: OwnAgent): Draft => ({
    id: agent.id,
    icon: faceOf(agent.id).icon,
    face: lookOf(agent.id).image ? "portrait" : "icon",
    image: lookOf(agent.id).image,
    name: lookOf(agent.id).name ?? nameFromID(agent.id),
    description: agent.description ?? "",
    system: agent.system ?? "",
    model: agent.model ?? "",
    access: accessOf({ permissions: withoutReach(agent.permissions) }),
    color: agent.color ?? "#7fa5ca",
  })
  const blank = (): Draft =>
    props.start.base
      ? {
          icon: faceOf(props.start.base.id).icon,
          face: "icon",
          name: `My ${roleLabel(props.start.base.id)}`,
          description: props.start.base.description ?? "",
          system: "",
          model: "",
          access: "standard",
          color: "#7fa5ca",
        }
      : { icon: "bot", face: "icon", name: "", description: "", system: "", model: "", access: "standard", color: "#7fa5ca" }
  const [draft, setDraft] = createSignal<Draft>(props.start.agent ? fromAgent(props.start.agent) : blank())
  const isNew = () => !draft().id

  async function save() {
    const current = draft()
    const id = current.id ?? slug(current.name)
    if (!id) return setError("Give it a name.")
    if (!current.id && list().some((agent) => agent.id === id))
      return setError(`You already have an agent called ${current.name}.`)
    setSaving(true)
    setError(undefined)
    try {
      // Its skill and connector limits live in the same rules; editing who it is keeps them.
      const kept = (list().find((agent) => agent.id === id)?.permissions ?? []).filter(
        (rule) => !withoutReach([rule]).length,
      )
      await window.caimex.agents.save({
        id,
        description: current.description,
        system: current.system,
        model: current.model || undefined,
        color: current.color,
        permissions: [...rulesFor(current.access), ...kept],
      })
      let image = current.face === "portrait" ? current.image : undefined
      if (current.face === "portrait" && current.pending) image = await window.caimex.avatars.save({ id, ...current.pending })
      if (current.face === "icon") await window.caimex.avatars.remove(id)
      setLook(id, { icon: current.icon, image, name: current.name.trim() })
      props.onDone(id)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  async function remove(id: string) {
    await window.caimex.agents.remove(id)
    await window.caimex.avatars.remove(id)
    props.onDone()
  }

  return (
    <div class="agent-editor-page">
      <aside class="agent-preview" style={{ "--agent": draft().color }}>
        <DraftFace draft={draft()} size={96} />
        <span class="agent-preview-name">{draft().name.trim() || "Your agent"}</span>
        <span class="agent-preview-about">{draft().description.trim() || "What it's for appears here."}</span>
        <span class="agent-preview-meta">
          {draft().model ? draft().model.split("/").at(-1) : "Uses the chat's model"}
        </span>
      </aside>
      <div class="agent-editor-inner">
        <h1>{isNew() ? "New agent" : `Edit ${draft().name}`}</h1>
        <Show when={isNew()}>
          <p class="pref-intro">
            An agent is someone to hand work to: a personality, instructions, a model and what it may do. Start from a
            template or from nothing.
          </p>
          <div class="template-row">
            <For each={TEMPLATES}>
              {(template) => (
                <button
                  class="template"
                  classList={{ current: draft().name === template.name }}
                  onClick={() => setDraft(fromTemplate(template))}
                  title={template.description}
                >
                  <span class="avatar" style={{ "--face": template.color, width: "34px", height: "34px" }}>
                    <Icon name={template.icon} size={17} />
                  </span>
                  <span class="template-name">{template.name}</span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <Editor
          api={props.api}
          draft={draft()}
          models={props.models}
          saving={saving()}
          error={error()}
          onChange={(next) => setDraft(next)}
          onSave={() => void save()}
          onCancel={() => props.onDone(draft().id)}
          onRemove={draft().id ? () => void remove(draft().id!) : undefined}
        />
      </div>
    </div>
  )
}

function Editor(props: {
  api: Api
  draft: Draft
  models: Model[]
  saving: boolean
  error?: string
  onChange: (draft: Draft) => void
  onSave: () => void
  onCancel: () => void
  onRemove?: () => void
}) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => props.onChange({ ...props.draft, [key]: value })
  const [confirming, setConfirming] = createSignal(false)
  const grouped = createMemo(() => {
    const groups = new Map<string, Model[]>()
    for (const model of props.models) groups.set(model.providerID, [...(groups.get(model.providerID) ?? []), model])
    return [...groups.entries()]
  })
  return (
    <div class="agent-editor">
      <div class="face-pick">
        <div class="filters" role="tablist" aria-label="Face">
          <button aria-selected={props.draft.face === "icon"} onClick={() => set("face", "icon")}>
            Icon
          </button>
          <button aria-selected={props.draft.face === "portrait"} onClick={() => set("face", "portrait")}>
            Portrait
          </button>
        </div>
        <Show
          when={props.draft.face === "portrait"}
          fallback={
            <div class="icon-pick" role="radiogroup" aria-label="Icon">
              <For each={FACE_ICONS}>
                {(icon) => (
                  <button
                    role="radio"
                    aria-checked={props.draft.icon === icon}
                    aria-label={icon}
                    style={{ "--face": props.draft.color }}
                    onClick={() => set("icon", icon)}
                  >
                    <Icon name={icon} size={18} />
                  </button>
                )}
              </For>
            </div>
          }
        >
          <PortraitMaker api={props.api} draft={props.draft} onMade={(image) => props.onChange({ ...props.draft, pending: image })} />
        </Show>
      </div>
      <div class="colour-pick" role="radiogroup" aria-label="Colour">
        <For each={COLOURS}>
          {(colour) => (
            <button
              role="radio"
              aria-checked={props.draft.color === colour}
              aria-label={colour}
              style={{ "--swatch": colour }}
              onClick={() => set("color", colour)}
            />
          )}
        </For>
      </div>
      <label class="form-row">
        <span>Name</span>
        <input
          class="field"
          value={props.draft.name}
          disabled={!!props.draft.id}
          placeholder="Spark, Study buddy, Sales coach…"
          onInput={(event) => set("name", event.currentTarget.value)}
        />
      </label>
      <label class="form-row">
        <span>What it's for</span>
        <input
          class="field"
          value={props.draft.description}
          placeholder="One line: shown when picking who to talk to"
          onInput={(event) => set("description", event.currentTarget.value)}
        />
      </label>
      <label class="form-row tall">
        <span>Personality and instructions</span>
        <textarea
          class="field"
          value={props.draft.system}
          placeholder="Who it is, how it talks, what it always or never does"
          onInput={(event) => set("system", event.currentTarget.value)}
        />
      </label>
      <label class="form-row">
        <span>Model</span>
        <select class="field" value={props.draft.model} onChange={(event) => set("model", event.currentTarget.value)}>
          <option value="">Whichever model the chat uses</option>
          <For each={grouped()}>
            {([provider, models]) => (
              <optgroup label={provider}>
                <For each={models}>
                  {(model) => <option value={`${model.providerID}/${model.id}`}>{model.name}</option>}
                </For>
              </optgroup>
            )}
          </For>
        </select>
      </label>
      <div class="form-row">
        <span>Without asking, it may</span>
        <div class="filters">
          <For each={ACCESS}>
            {(item) => (
              <button
                aria-selected={props.draft.access === item.id}
                title={item.detail}
                onClick={() => set("access", item.id)}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>
      </div>
      <Show when={props.error}>
        <p class="lib-error">{props.error}</p>
      </Show>
      <div class="dialog-actions spread">
        <Show when={props.onRemove} fallback={<span />}>
          <Show
            when={confirming()}
            fallback={
              <button class="button quiet" onClick={() => setConfirming(true)}>
                Delete agent
              </button>
            }
          >
            <button class="button danger" onClick={() => props.onRemove!()}>
              Delete for good
            </button>
          </Show>
        </Show>
        <div class="dialog-actions">
          <button class="button quiet" onClick={props.onCancel}>
            Cancel
          </button>
          <button class="button primary" disabled={props.saving || !props.draft.name.trim()} onClick={props.onSave}>
            {props.saving ? "Saving…" : props.draft.id ? "Save changes" : "Create agent"}
          </button>
        </div>
      </div>
    </div>
  )
}

// The face as it will look once saved: a new portrait, the saved one, or the icon.
function DraftFace(props: { draft: Draft; size: number }) {
  const source = () =>
    props.draft.face !== "portrait"
      ? undefined
      : props.draft.pending
        ? `data:${props.draft.pending.mime};base64,${props.draft.pending.data}`
        : props.draft.image && props.draft.id
          ? portraitURL(props.draft.id, props.draft.image)
          : undefined
  return (
    <span
      class="avatar"
      classList={{ portrait: !!source() }}
      style={{ "--face": props.draft.color, width: `${props.size}px`, height: `${props.size}px` }}
    >
      <Show when={source()} fallback={<Icon name={props.draft.icon} size={Math.round(props.size * 0.48)} />}>
        <img src={source()} alt="" />
      </Show>
    </span>
  )
}

const COLOUR_WORDS: Record<string, string> = {
  "#7fa5ca": "soft blue",
  "#14e0a1": "mint green",
  "#d4a84f": "warm gold",
  "#de8a6a": "terracotta",
  "#a18cd1": "lavender",
  "#6fb3b8": "teal",
  "#c98bb9": "dusty pink",
  "#8f98a8": "slate grey",
}

// A portrait from any image model the Caimex gateway offers (GPT Image, Flux, Gemini…),
// drawn from who the agent is.
function PortraitMaker(props: { api: Api; draft: Draft; onMade: (image: GeneratedImage) => void }) {
  const [models] = createResource(async () => imageModels(await props.api.imageModels().catch(() => [])))
  const available = () => (models.error ? [] : (models.latest ?? []))
  const [style, setStyle] = createSignal(PORTRAIT_STYLES[0].id)
  const [chosen, setChosen] = createSignal("auto")
  const [idea, setIdea] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()

  const prompt = () => {
    const who = props.draft.name.trim() || "an assistant"
    const about = props.draft.description.trim()
    const look = PORTRAIT_STYLES.find((item) => item.id === style())!.prompt
    return [
      `A square profile picture for an AI assistant called ${who}${about ? ` (${about.replace(/\.$/, "")})` : ""}.`,
      idea().trim() ? `It shows ${idea().trim()}.` : "Show a friendly character or emblem that fits what it does.",
      `Style: ${look}.`,
      `One centred subject on a plain ${COLOUR_WORDS[props.draft.color] ?? `soft ${props.draft.color}`} background, readable at small sizes. No text, letters or logos.`,
    ].join(" ")
  }

  async function make() {
    const ref =
      chosen() === "auto"
        ? pick(available(), prompt())
        : (() => {
            const model = available().find((item) => `${item.providerID}/${item.id}` === chosen())
            return model && { id: model.id, providerID: model.providerID }
          })()
    if (!ref) return setError("No image model is available. Sign in to Caimex to use its image models.")
    setBusy(true)
    setError(undefined)
    try {
      const result = await props.api.generateImage({ model: ref, prompt: prompt(), n: 1, aspect: "1:1" })
      const image = result.images[0]
      if (!image) throw new Error("The model sent nothing back. Try again or pick another model.")
      props.onMade(image)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div class="portrait-maker">
      <div class="portrait-row">
        <DraftFace draft={props.draft} size={72} />
        <div class="portrait-controls">
          <div class="filters">
            <For each={PORTRAIT_STYLES}>
              {(item) => (
                <button aria-selected={style() === item.id} onClick={() => setStyle(item.id)}>
                  {item.label}
                </button>
              )}
            </For>
          </div>
          <input
            class="field"
            placeholder="What it shows, if you have an idea: an owl in glasses, a lighthouse…"
            value={idea()}
            onInput={(event) => setIdea(event.currentTarget.value)}
          />
          <div class="portrait-actions">
            <select class="field narrow" value={chosen()} onChange={(event) => setChosen(event.currentTarget.value)}>
              <option value="auto">Best image model</option>
              <For each={available()}>
                {(model) => <option value={`${model.providerID}/${model.id}`}>{model.name}</option>}
              </For>
            </select>
            <button class="button primary" disabled={busy()} onClick={() => void make()}>
              {busy() ? "Drawing…" : props.draft.pending || props.draft.image ? "Draw another" : "Draw portrait"}
            </button>
          </div>
        </div>
      </div>
      <Show when={error()}>
        <p class="lib-error">{error()}</p>
      </Show>
    </div>
  )
}
