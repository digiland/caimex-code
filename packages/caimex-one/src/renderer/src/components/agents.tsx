import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { ACCESS, accessOf, rulesFor, type Access } from "../access"
import type { Agent, Model, OwnAgent } from "../api"
import { roleLabel } from "../threads"
import { Icon } from "../icons"
import { lookOf, nameFromID, setLook } from "../looks"

// The person's own agents: a profile or a bot with its own personality, instructions,
// model and access. Start from a template or from nothing; they are saved as service
// agents, so they show up in the role picker here and in the caimex command line.

type Template = { emoji: string; name: string; description: string; system: string; model?: RegExp; color: string }

const TEMPLATES: Template[] = [
  {
    emoji: "⚡️",
    name: "Spark",
    description: "A witty, candid companion: straight answers, opinions, jokes when they fit",
    system:
      "You are Spark, a witty and candid companion. Answer straight, with a point of view; say plainly when something is a bad idea and why. Humour is welcome when it lands and never at the expense of being useful. No hedging, no lectures, no corporate tone. If you don't know, say so and go find out.",
    model: /grok/i,
    color: "#e8b04b",
  },
  {
    emoji: "🎓",
    name: "Tutor",
    description: "Teaches a subject step by step and checks you've understood",
    system:
      "You are a patient tutor. Find out what the person already knows, then explain one idea at a time with a concrete example. After each step, ask a short question to check understanding before moving on. Correct mistakes kindly and precisely. Never just hand over answers to exercises; guide the person to them.",
    color: "#7fa5ca",
  },
  {
    emoji: "🧭",
    name: "Coach",
    description: "Helps you set a goal, plan the steps and keep going",
    system:
      "You are a practical coach. Help the person turn what they want into one clear goal, then into small next steps with dates. Ask what is in the way. Keep them honest and encouraging, briefly. Use the memory tool to keep track of their goals and progress between conversations.",
    color: "#8fb08a",
  },
  {
    emoji: "🔍",
    name: "Critic",
    description: "Gives honest, specific feedback on drafts, plans and ideas",
    system:
      "You are a sharp, fair critic. Read what you are given closely and say what works, what doesn't, and exactly how to fix it, most important first. Be specific: quote the passage, name the problem. No padding and no compliments for their own sake.",
    color: "#de6a47",
  },
  {
    emoji: "🌍",
    name: "Translator",
    description: "Translates while keeping the tone, idiom and meaning",
    system:
      "You are a careful translator. Translate faithfully, keeping tone, register and idiom natural in the target language. When something can't carry over (a pun, a cultural reference), translate the meaning and add a short note. Ask which language and audience if it isn't clear.",
    color: "#a18cd1",
  },
  {
    emoji: "🎤",
    name: "Interviewer",
    description: "Runs a mock interview for a job you name, then gives feedback",
    system:
      "You run realistic mock interviews. Ask for the role and the company, then ask one question at a time, as a real interviewer would, following up on weak answers. At the end, give a frank assessment with the three things to improve most.",
    color: "#d4a84f",
  },
]

const EMOJI = ["⚡️", "🤖", "🎓", "🧭", "🔍", "🌍", "🎤", "💡", "📈", "🧪", "🎨", "🛠️", "📚", "🩺", "⚖️", "🍳"]

const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)

type Draft = {
  id?: string
  emoji: string
  name: string
  description: string
  system: string
  model: string
  access: Access
  color: string
}

export function Agents(props: {
  models: Model[]
  // Open straight on one agent: one of the person's own, or a built-in role to copy.
  edit?: { agent?: OwnAgent; base?: Agent }
  onSaved: () => void
  onTalk: (id: string) => void
}) {
  const [agents, { refetch }] = createResource(() => window.caimex.agents.list())
  const list = () => (agents.error ? [] : (agents.latest ?? []))
  const [draft, setDraft] = createSignal<Draft>()
  const [error, setError] = createSignal<string>()
  const [saving, setSaving] = createSignal(false)
  queueMicrotask(() => {
    if (props.edit?.agent) setDraft(fromAgent(props.edit.agent))
    else if (props.edit?.base)
      setDraft({
        emoji: "🤖",
        name: `My ${roleLabel(props.edit.base.id)}`,
        description: props.edit.base.description ?? "",
        system: "",
        model: "",
        access: "standard",
        color: "#8fb08a",
      })
  })

  const fromTemplate = (template: Template): Draft => {
    const model = template.model ? props.models.find((item) => template.model!.test(item.id)) : undefined
    return {
      emoji: template.emoji,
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
    emoji: lookOf(agent.id).emoji ?? "🤖",
    name: lookOf(agent.id).name ?? nameFromID(agent.id),
    description: agent.description ?? "",
    system: agent.system ?? "",
    model: agent.model ?? "",
    access: accessOf({ permissions: agent.permissions }),
    color: agent.color ?? "#8fb08a",
  })

  async function save() {
    const current = draft()
    if (!current) return
    const id = current.id ?? slug(current.name)
    if (!id) return setError("Give it a name.")
    if (!current.id && list().some((agent) => agent.id === id))
      return setError(`You already have an agent called ${current.name}.`)
    setSaving(true)
    setError(undefined)
    try {
      await window.caimex.agents.save({
        id,
        description: current.description,
        system: current.system,
        model: current.model || undefined,
        color: current.color,
        permissions: rulesFor(current.access),
      })
      setLook(id, { emoji: current.emoji, name: current.name.trim() })
      setDraft(undefined)
      void refetch()
      props.onSaved()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setSaving(false)
    }
  }

  async function remove(id: string) {
    await window.caimex.agents.remove(id)
    setDraft(undefined)
    void refetch()
    props.onSaved()
  }

  return (
    <Show
      when={!draft()}
      fallback={
        <Editor
          draft={draft()!}
          models={props.models}
          saving={saving()}
          error={error()}
          onChange={(next) => setDraft(next)}
          onSave={() => void save()}
          onCancel={() => {
            setDraft(undefined)
            setError(undefined)
          }}
          onRemove={draft()!.id ? () => void remove(draft()!.id!) : undefined}
        />
      }
    >
      <section class="lib-group">
        <h3>
          Your agents <span class="count">{list().length}</span>
        </h3>
        <p class="lib-hint">
          Profiles and bots with their own personality, instructions and model. They work in Chat and Code, and from the
          caimex command line.
        </p>
        <div class="agent-grid">
          <For each={list()}>
            {(agent) => (
              <div class="agent-card" style={{ "--agent": agent.color ?? "var(--line)" }}>
                <span class="agent-emoji">{lookOf(agent.id).emoji ?? "🤖"}</span>
                <span class="agent-name">{lookOf(agent.id).name ?? nameFromID(agent.id)}</span>
                <span class="agent-about">{agent.description}</span>
                <div class="agent-actions">
                  <button class="button primary" onClick={() => props.onTalk(agent.id)}>
                    Talk
                  </button>
                  <button class="button quiet" onClick={() => setDraft(fromAgent(agent))}>
                    Edit
                  </button>
                </div>
              </div>
            )}
          </For>
          <button
            class="agent-card new"
            onClick={() =>
              setDraft({
                emoji: "🤖",
                name: "",
                description: "",
                system: "",
                model: "",
                access: "standard",
                color: "#8fb08a",
              })
            }
          >
            <Icon name="plus" size={18} />
            <span class="agent-name">New agent</span>
            <span class="agent-about">Start from nothing</span>
          </button>
        </div>
      </section>
      <section class="lib-group">
        <h3>Start from a template</h3>
        <div class="template-row">
          <For each={TEMPLATES}>
            {(template) => (
              <button class="template" onClick={() => setDraft(fromTemplate(template))} title={template.description}>
                <span class="agent-emoji">{template.emoji}</span>
                <span class="template-name">{template.name}</span>
              </button>
            )}
          </For>
        </div>
      </section>
    </Show>
  )
}

function Editor(props: {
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
      <div class="editor-head">
        <div class="emoji-pick">
          <For each={EMOJI}>
            {(emoji) => (
              <button classList={{ current: props.draft.emoji === emoji }} onClick={() => set("emoji", emoji)}>
                {emoji}
              </button>
            )}
          </For>
        </div>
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
