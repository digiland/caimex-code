import { createMemo } from "solid-js"
import { ACCESS, accessLabel, type Access } from "../access"
import type { ModelRef } from "../api"
import { faceOf, isOwnAgent } from "../avatars"
import { folderName, tidyPath } from "../format"
import { Icon } from "../icons"
import { contextLabel } from "../models"
import { pickableRoles, roleHint, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { Menu, type MenuItem } from "./menu"
import { keys } from "../keys"

const PROVIDERS: Record<string, string> = { caimex: "Caimex", anthropic: "Anthropic", openai: "OpenAI" }

// Coding mode switcher for Code threads: crisp Build / Plan toggle instead of chat personas.
export function CodeModePicker(props: { value: string | undefined; onPick: (id: string) => void }) {
  const mode = () => (props.value === "plan" ? "plan" : "build")
  return (
    <div class="code-mode-toggle" role="radiogroup" aria-label="Coding mode">
      <button
        type="button"
        role="radio"
        aria-checked={mode() === "build"}
        classList={{ active: mode() === "build" }}
        title="Build: read, edit files, and run commands"
        onClick={() => props.onPick("build")}
      >
        <Icon name="code" size={12} />
        <span>Build</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode() === "plan"}
        classList={{ active: mode() === "plan" }}
        title="Plan: read and plan without changing files"
        onClick={() => props.onPick("plan")}
      >
        <Icon name="compass" size={12} />
        <span>Plan</span>
      </button>
    </div>
  )
}

// Who does the work.
export function RolePicker(props: { ws: Workspace; value: string | undefined; onPick: (id: string) => void }) {
  const items = createMemo<MenuItem[]>(() =>
    // A person's agents are reached through the Agents tab; a chat or code thread
    // chooses between the built-in roles.
    pickableRoles(props.ws.catalog().agents)
      .filter((agent) => !isOwnAgent(agent.id))
      .map((agent) => ({
        id: agent.id,
        label: roleLabel(agent.id),
        detail: roleHint(agent),
        checked: agent.id === (props.value ?? "build"),
      })),
  )
  const color = () => {
    const id = props.value ?? "build"
    const own = props.ws.ownAgents().find((agent) => agent.id === id)
    return faceOf(id, own?.color).color
  }
  return (
    <Menu items={items()} onPick={props.onPick} side="up" title={keys("Who does the work (⌘⇧R)")} hook="role">
      <span class="role-dot" style={{ background: color() }} />
      <span class="truncate">{roleLabel(props.value)}</span>
      <Icon name="chevron" size={11} class="caret" />
    </Menu>
  )
}

export function ModelPicker(props: { ws: Workspace; value: ModelRef | undefined; onPick: (model: ModelRef) => void }) {
  const items = createMemo<MenuItem[]>(() =>
    props.ws.catalog().models.map((model) => ({
      id: `${model.providerID}/${model.id}`,
      label: model.name.split("/").at(-1)!,
      detail: model.name.includes("/") ? model.name : undefined,
      group: PROVIDERS[model.providerID] ?? model.providerID,
      aside: contextLabel(model),
      checked: model.id === props.value?.id && model.providerID === props.value?.providerID,
    })),
  )
  // Gateway names carry their route ("Caimex2/deepseek-ai/DeepSeek-V4"); the last part is the model.
  const label = () => (props.ws.modelOf(props.value)?.name ?? props.value?.id ?? "Default model").split("/").at(-1)!
  return (
    <Menu
      items={items()}
      side="up"
      hook="model"
      searchable
      placeholder="Find a model"
      title={keys("Model (⌘⇧M)")}
      onPick={(id) => {
        const slash = id.indexOf("/")
        props.onPick({ providerID: id.slice(0, slash), id: id.slice(slash + 1) })
      }}
    >
      <span class="truncate">{label()}</span>
      <Icon name="chevron" size={11} class="caret" />
    </Menu>
  )
}

// How much it may do without asking. Full access is a deliberate choice, so it is
// confirmed before it takes effect.
export function AccessPicker(props: { ws: Workspace; value: Access; onPick: (access: Access) => void }) {
  const items = createMemo<MenuItem[]>(() =>
    ACCESS.map((item) => ({ id: item.id, label: item.label, detail: item.detail, checked: item.id === props.value })),
  )
  return (
    <Menu
      items={items()}
      side="up"
      title={keys("What it may do without asking (⌘⇧A)")}
      hook="access"
      onPick={(id) => {
        const access = id as Access
        if (access !== "full" || props.value === "full") return props.onPick(access)
        props.ws.confirm({
          title: "Give this thread full access?",
          body: "It will edit files, run commands and read secrets files such as .env without asking first. Use it for work you would let run unattended.",
          action: "Allow everything",
          danger: true,
          run: () => props.onPick("full"),
        })
      }}
    >
      <Icon name="shield" size={13} class={`access-icon ${props.value}`} />
      <span class={`truncate access-text ${props.value}`}>{accessLabel(props.value)}</span>
    </Menu>
  )
}

// The project a new code thread works in.
export function ProjectPicker(props: { ws: Workspace }) {
  const home = () => props.ws.places()?.home
  const items = createMemo<MenuItem[]>(() => [
    ...props.ws
      .recentFolders()
      .slice(0, 10)
      .map((directory) => ({
        id: directory,
        label: folderName(directory),
        detail: tidyPath(directory, home()),
        group: "Recent projects",
        checked: props.ws.project() === directory,
      })),
    { id: "choose", label: "Open a project…", group: props.ws.recentFolders().length ? "Elsewhere" : undefined },
  ])
  return (
    <Menu
      items={items()}
      side="up"
      searchable={props.ws.recentFolders().length > 6}
      placeholder="Find a project"
      title="The project it works in"
      hook="project"
      onPick={(id) => {
        if (id === "choose") return void props.ws.pickProject()
        props.ws.chooseProject(id)
      }}
    >
      <Icon name="folder" size={14} />
      <span class="truncate">{props.ws.project() ? folderName(props.ws.project()!) : "Choose a project"}</span>
      <Icon name="chevron" size={11} class="caret" />
    </Menu>
  )
}
