import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import type { Rating, ToolEntry } from "../api"
import { matches, relativeTime } from "../format"
import { Icon } from "../icons"

// Settings → Tools: every tool the assistant can use, each with a switch. A tool that
// is off is gone from what the model sees in every thread, whatever its access level.
// Settings → Ratings: the 👍 and 👎 you gave replies, kept on this Mac.

// Plain names for the tools people meet most; anything else shows its own name.
const NAMES: Record<string, string> = {
  shell: "Run commands",
  read: "Read files",
  write: "Create files",
  edit: "Edit files",
  patch: "Edit files (patches)",
  glob: "Find files by name",
  grep: "Search inside files",
  webfetch: "Open web pages",
  websearch: "Search the web",
  question: "Ask you questions",
  skill: "Use skills",
  subagent: "Hand work to helpers",
  todowrite: "Keep a to-do list",
  memory: "Remember things about you",
  read_document: "Read documents (PDF, Word, Excel)",
  http_request: "Call web services",
  notify: "Send you notifications",
  save_skill: "Save new skills",
  ask_secret: "Ask you for a key or token",
  show_visual: "Show charts and diagrams",
  app_theme: "Change how Caimex One looks",
  search_conversations: "Search earlier conversations",
  code_navigation: "Navigate code (definitions, references, errors)",
  experimental_image_generate: "Make images",
  execute: "Run several tools in one go (Code Mode)",
  opencode_models: "List the models you can use",
  opencode_session_move: "Move a thread to another folder",
  opencode_session_rename: "Rename a thread",
  opencode_worktree_create: "Make a separate working copy",
  opencode_worktree_list: "List working copies",
  opencode_worktree_remove: "Remove a working copy",
  opencode_list_mcp_resources: "List what connections offer",
  opencode_read_mcp_resource: "Read from a connection",
}
const nameOf = (id: string) => NAMES[id] ?? id

export function ToolsSettingsPage() {
  const [tools, { mutate }] = createResource(() => window.caimex.tools.get())
  const [query, setQuery] = createSignal("")
  const shown = createMemo(() =>
    (tools() ?? [])
      .filter((tool) => !query() || matches(`${tool.id} ${NAMES[tool.id] ?? ""} ${tool.about}`, query()))
      .sort((a, b) => nameOf(a.id).localeCompare(nameOf(b.id))),
  )
  const switchTo = async (tool: ToolEntry, on: boolean) => {
    mutate((tools() ?? []).map((item) => (item.id === tool.id ? { ...item, on } : item)))
    await window.caimex.tools.set(tool.id, on)
  }
  return (
    <>
      <h3>Tools</h3>
      <p class="pref-intro">
        What the assistant can use. Switch a tool off and it disappears for every thread, whatever the thread may do
        without asking. Tools from connections are under Connections.
      </p>
      <Show when={(tools() ?? []).length > 8}>
        <label class="search tools-search">
          <Icon name="search" size={14} />
          <input placeholder="Find a tool" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
      </Show>
      <For
        each={shown()}
        fallback={
          <p class="lib-hint">
            {tools.loading ? "Loading…" : "The list appears once the assistant has started in this app."}
          </p>
        }
      >
        {(tool) => (
          <div class="pref">
            <div class="pref-text">
              <span class="pref-label">
                {NAMES[tool.id] ?? tool.id}
                <Show when={NAMES[tool.id]}>
                  <code class="tool-id">{tool.id}</code>
                </Show>
              </span>
              <Show when={tool.about}>
                <span class="pref-hint">{tool.about}</span>
              </Show>
            </div>
            <div class="pref-control">
              <button
                class="toggle"
                role="switch"
                aria-checked={tool.on}
                aria-label={NAMES[tool.id] ?? tool.id}
                onClick={() => void switchTo(tool, !tool.on)}
              >
                <span />
              </button>
            </div>
          </div>
        )}
      </For>
    </>
  )
}

export function RatingsSettingsPage() {
  const [ratings, { refetch }] = createResource(() => window.caimex.feedback.all())
  const [filter, setFilter] = createSignal<"all" | Rating["rating"]>("all")
  const shown = () => (ratings() ?? []).filter((item) => filter() === "all" || item.rating === filter())
  const count = (rating: Rating["rating"]) => (ratings() ?? []).filter((item) => item.rating === rating).length
  const save = () => {
    const blob = new Blob([`${JSON.stringify(ratings() ?? [], null, 2)}\n`], { type: "application/json" })
    const link = document.createElement("a")
    link.href = URL.createObjectURL(blob)
    link.download = "caimex-ratings.json"
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <>
      <h3>Ratings</h3>
      <p class="pref-intro">
        The replies you marked good or bad, with what you said about them. They stay on this Mac; nothing is sent
        anywhere.
      </p>
      <div class="history-tools">
        <div class="filters">
          <button aria-selected={filter() === "all"} onClick={() => setFilter("all")}>
            All
          </button>
          <button aria-selected={filter() === "up"} onClick={() => setFilter("up")}>
            Good {count("up")}
          </button>
          <button aria-selected={filter() === "down"} onClick={() => setFilter("down")}>
            Bad {count("down")}
          </button>
        </div>
        <span class="spacer" />
        <Show when={ratings()?.length}>
          <button class="button quiet" onClick={save}>
            Save as a file
          </button>
          <button class="button quiet" onClick={() => void window.caimex.feedback.forget("all").then(() => refetch())}>
            Clear
          </button>
        </Show>
      </div>
      <For each={shown()} fallback={<p class="lib-hint">Nothing rated yet. Hover a reply to rate it.</p>}>
        {(item) => (
          <div class="history-item">
            <p>
              <Icon name={item.rating === "up" ? "thumbup" : "thumbdown"} size={13} /> {item.excerpt || "(no text)"}
            </p>
            <Show when={item.note}>
              <p class="rating-said">“{item.note}”</p>
            </Show>
            <div class="history-meta">
              <span>
                {relativeTime(item.at)}
                {item.model ? ` · ${item.model}` : ""}
              </span>
              <span class="spacer" />
              <button
                class="ghost"
                title="Forget this rating"
                onClick={() => void window.caimex.feedback.forget(item.messageID).then(() => refetch())}
              >
                <Icon name="close" size={13} />
              </button>
            </div>
          </div>
        )}
      </For>
    </>
  )
}
