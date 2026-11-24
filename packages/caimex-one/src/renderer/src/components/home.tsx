import { createMemo, createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import type { GitInfo } from "../api"
import { folderName, relativeTime, tidyPath } from "../format"
import { Icon, type IconName } from "../icons"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { Avatar } from "./agents-page"
import { Composer } from "./composer"
import { AccessPicker, CodeModePicker, ModelPicker, ProjectPicker, RolePicker } from "./pickers"
import { local } from "../keys"

type Starter = {
  title: string
  about: string
  text: string
  role: string
  icon: IconName
  accent?: string
  badge?: string
  action?: "images"
}

const CHAT_STARTERS: Starter[] = [
  {
    title: "Research",
    about: "Cited brief with verified sources",
    text: "Research ",
    role: "research",
    icon: "search",
    accent: "var(--net)",
  },
  {
    title: "Image Studio",
    about: "Generate or edit visuals",
    text: "",
    role: "build",
    icon: "image",
    accent: "var(--write)",
    action: "images",
  },
  {
    title: "Design studio",
    about: "Posters, slides & social posts",
    text: "Design ",
    role: "build",
    icon: "brush",
    accent: "#a855f7",
  },
  {
    title: "Draft writing",
    about: "Emails, memos & proposals",
    text: "Draft ",
    role: "writer",
    icon: "pen",
    accent: "var(--primary)",
  },
  {
    title: "Analyse data",
    about: "Spreadsheets, CSVs & exports",
    text: "Analyse ",
    role: "analyst",
    icon: "chart",
    accent: "var(--read)",
  },
  {
    title: local("Local task"),
    about: local("Files, scripts & errands on this Mac"),
    text: "",
    role: "build",
    icon: "wrench",
    accent: "var(--muted)",
  },
]

function codeStarters(changed: number): Starter[] {
  return [
    {
      title: "Review changes",
      about: changed > 0 ? `Inspect ${changed} uncommitted ${changed === 1 ? "file" : "files"}` : "Review recent commits & diff",
      text: "/review",
      role: "build",
      icon: "check",
      accent: changed > 0 ? "var(--write)" : "var(--read)",
      badge: changed > 0 ? `${changed}` : undefined,
    },
    {
      title: "Fix a bug",
      about: "Trace an error and add a regression test",
      text: "Fix this bug: ",
      role: "build",
      icon: "wrench",
      accent: "var(--run)",
    },
    {
      title: "Build a feature",
      about: "Plan, implement & verify changes",
      text: "Build ",
      role: "build",
      icon: "plus",
      accent: "var(--primary)",
    },
    {
      title: "Explore codebase",
      about: "Map architecture, entry points & flows",
      text: "Explain how this project is put together: ",
      role: "plan",
      icon: "compass",
      accent: "var(--net)",
    },
    {
      title: "Run & fix tests",
      about: "Execute the test suite and fix failures",
      text: "Run the tests in this project and fix any failures.",
      role: "build",
      icon: "flask",
      accent: "var(--read)",
    },
    {
      title: "Inspect in browser",
      about: "Open the local app and debug UI issues",
      text: "Start the app, open it in the browser pane, and inspect ",
      role: "build",
      icon: "globe",
      accent: "#a855f7",
    },
  ]
}

function greeting() {
  const hour = new Date().getHours()
  if (hour < 5) return "Still up. What do you need?"
  if (hour < 12) return "Morning. What do you need?"
  if (hour < 18) return "What do you need?"
  return "Evening. What do you need?"
}

export function Home(props: {
  ws: Workspace
  onImages: () => void
  onAgents: () => void
  onConnections: () => void
  onApprovals: () => void
  onMemory: () => void
}) {
  const ws = props.ws
  const [seed, setSeed] = createSignal<{ text: string; at: number }>()
  const code = () => ws.tab() === "code"
  const activeProject = () => (code() ? ws.project() : undefined)

  const [git] = createResource(activeProject, (directory) =>
    window.caimex.places.gitInfo(directory).catch((): GitInfo => ({ isGit: false, changed: 0, staged: 0, untracked: 0 })),
  )
  const [projectMemory] = createResource(activeProject, (directory) =>
    window.caimex.memory
      .read(directory)
      .then((res) => (res.on ? (res.stores.project?.length ?? 0) : 0))
      .catch(() => 0),
  )

  const recentInProject = createMemo(() => {
    const dir = activeProject()
    if (!dir) return []
    return ws.sessions.list
      .filter((session) => ws.kind(session) === "code" && !ws.isSide(session.id) && session.location.directory === dir)
      .sort((a, b) => b.time.updated - a.time.updated)
      .slice(0, 3)
  })

  const chatRoles = createMemo(() => {
    const own = new Map(ws.ownAgents().map((agent) => [agent.id, agent]))
    const available = pickableRoles(ws.catalog().agents)
    // Custom agents first, then core work/chat roles (excluding plan on Chat).
    const custom = available.filter((agent) => own.has(agent.id))
    const builtIn = available.filter((agent) => !own.has(agent.id) && agent.id !== "plan")
    return [...custom, ...builtIn].slice(0, 7).map((agent) => ({
      id: agent.id,
      description: agent.description,
      color: own.get(agent.id)?.color,
    }))
  })

  const starters = createMemo(() => (code() ? codeStarters(git.latest?.changed ?? 0) : CHAT_STARTERS))
  const waitingCount = () => ws.waiting().size

  async function use(starter: Starter) {
    if (starter.action === "images") return props.onImages()
    if (code() && !ws.project() && !(await ws.pickProject())) return
    const available = pickableRoles(ws.catalog().agents).map((agent) => agent.id)
    ws.setRole(available.includes(starter.role) ? starter.role : "build")
    setSeed({ text: starter.text, at: Date.now() })
  }

  function insertHint(text: string) {
    setSeed({ text, at: Date.now() })
  }

  return (
    <div class="home" data-ui="home">
      <div class="home-inner">
        <Show when={waitingCount() > 0}>
          <button class="home-alert" onClick={props.onApprovals}>
            <span class="home-alert-dot" />
            <span>
              {waitingCount()} {waitingCount() === 1 ? "thread is" : "threads are"} waiting for your approval
            </span>
            <span class="home-alert-cta">Review</span>
            <Icon name="right" size={12} />
          </button>
        </Show>

        <Show when={code() && ws.project()}>
          <div class="repo-strip">
            <div class="repo-switch">
              <For each={ws.recentFolders().slice(0, 4)}>
                {(directory) => (
                  <button
                    class="repo-pill"
                    classList={{ current: ws.project() === directory }}
                    title={tidyPath(directory, ws.places()?.home)}
                    onClick={() => ws.chooseProject(directory)}
                  >
                    <Icon name="folder" size={13} />
                    <span class="truncate">{folderName(directory)}</span>
                  </button>
                )}
              </For>
              <button class="repo-pill open" title="Open another folder" onClick={() => void ws.pickProject()}>
                <Icon name="plus" size={12} />
                <span>Open…</span>
              </button>
            </div>
          </div>
        </Show>

        <div class="home-hero">
          <h1>
            {code()
              ? ws.project()
                ? `What should change in ${folderName(ws.project()!)}?`
                : "Choose a project"
              : greeting()}
          </h1>
          <Show
            when={code() && ws.project()}
            fallback={
              <p class="home-sub">
                {code()
                  ? "Pick a recent repository or open a folder to start a focused coding thread."
                  : "Ask a question, hand over a multi-step task, or switch into a specialist role."}
              </p>
            }
          >
            <div class="repo-meta">
              <Show when={git.latest?.isGit && git.latest.branch}>
                <span class="meta-pill branch" title="Current git branch">
                  <Icon name="code" size={12} />
                  {git.latest!.branch}
                </span>
              </Show>
              <Show when={git.latest?.isGit && git.latest.changed > 0}>
                <button
                  class="meta-pill dirty"
                  title="Review uncommitted changes"
                  onClick={() => insertHint("/review")}
                >
                  <span class="meta-dot" />
                  {git.latest!.changed} uncommitted
                </button>
              </Show>
              <Show when={git.latest?.isGit && git.latest.changed === 0}>
                <span class="meta-pill clean">Clean working tree</span>
              </Show>
              <Show when={(projectMemory.latest ?? 0) > 0}>
                <button class="meta-pill memory" title="View folder memory" onClick={props.onMemory}>
                  <Icon name="brain" size={12} />
                  {projectMemory.latest} folder {projectMemory.latest === 1 ? "note" : "notes"}
                </button>
              </Show>
              <span class="meta-path truncate" title={ws.project()}>
                {tidyPath(ws.project()!, ws.places()?.home)}
              </span>
            </div>
          </Show>
        </div>

        <Show when={code() && !ws.project()}>
          <div class="projects">
            <For each={ws.recentFolders().slice(0, 6)}>
              {(directory) => (
                <button class="project" onClick={() => ws.chooseProject(directory)}>
                  <Icon name="folder" size={15} />
                  <span class="project-name">{folderName(directory)}</span>
                  <span class="project-path">{tidyPath(directory, ws.places()?.home)}</span>
                </button>
              )}
            </For>
            <button class="project open" onClick={() => void ws.pickProject()}>
              <Icon name="plus" size={15} />
              <span class="project-name">Open a project…</span>
            </button>
          </div>
        </Show>

        <Composer
          draftKey={`new-${ws.tab()}`}
          busy={ws.starting()}
          placeholder={
            code()
              ? "Describe the change, paste an error, or @mention a file…"
              : "Ask anything, or hand over a task: research, images, designs, files…"
          }
          seed={seed()}
          suggest={ws.suggest(() => (code() ? ws.project() : ws.places()?.chat))}
          onSend={(text, files) => ws.start(text, files)}
          onStop={() => {}}
          chips={
            <>
              <Show when={code()}>
                <ProjectPicker ws={ws} />
              </Show>
              <Show when={code()} fallback={<RolePicker ws={ws} value={ws.role()} onPick={ws.setRole} />}>
                <CodeModePicker value={ws.role()} onPick={ws.setRole} />
              </Show>
              <ModelPicker ws={ws} value={ws.newModel()} onPick={ws.preferModel} />
              <AccessPicker ws={ws} value={ws.access()} onPick={ws.setAccess} />
            </>
          }
        />

        <Show when={ws.signedIn() === false}>
          <div class="welcome">
            <div class="welcome-text">
              <h2>Sign in to start</h2>
              <p>
                Caimex One works through your Caimex account: its models, web search and voice. Your chats, files and
                agents stay on {local("this Mac")}.
              </p>
            </div>
            <div class="welcome-actions">
              <button class="button primary" onClick={() => void ws.signIn()}>
                Sign in to Caimex
              </button>
              <button class="button quiet" onClick={props.onConnections}>
                Use another account
              </button>
            </div>
          </div>
        </Show>

        <Show when={!code() && chatRoles().length > 0}>
          <div class="agent-strip">
            <For each={chatRoles()}>
              {(agent) => (
                <button
                  class="agent-chip"
                  classList={{ current: (ws.role() ?? "build") === agent.id }}
                  title={agent.description}
                  style={{ "--agent": agent.color ?? "var(--line)" }}
                  onClick={() => ws.setRole(agent.id)}
                >
                  <Avatar id={agent.id} color={agent.color} size={18} />
                  <span>{roleLabel(agent.id)}</span>
                </button>
              )}
            </For>
            <button class="agent-chip add" onClick={props.onAgents}>
              <Icon name="plus" size={12} />
              <span>New agent</span>
            </button>
          </div>
        </Show>

        <div class="home-cards">
          <For each={starters()}>
            {(starter) => (
              <button class="home-card" onClick={() => void use(starter)}>
                <span class="home-card-icon" style={{ "--accent": starter.accent ?? "var(--muted)" }}>
                  <Icon name={starter.icon} size={15} />
                </span>
                <span class="home-card-body">
                  <span class="home-card-title">
                    {starter.title}
                    <Show when={starter.badge}>
                      <span class="home-card-badge">{starter.badge}</span>
                    </Show>
                  </span>
                  <span class="home-card-about">{starter.about}</span>
                </span>
              </button>
            )}
          </For>
        </div>

        <Show when={code() && recentInProject().length > 0}>
          <section class="home-recent">
            <div class="home-recent-head">
              <span>Recent in {folderName(ws.project()!)}</span>
            </div>
            <div class="home-recent-list">
              <For each={recentInProject()}>
                {(session) => {
                  const waiting = () => ws.waiting().has(session.id)
                  const busy = () => ws.busy(session.id)
                  return (
                    <button class="home-recent-row" onClick={() => ws.select(session.id)}>
                      <span class="home-recent-dot" classList={{ waiting: waiting(), busy: busy() }} />
                      <span class="truncate">{ws.threadTitle(session.id)}</span>
                      <span class="home-recent-time">{relativeTime(session.time.updated)}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </section>
        </Show>

        <div class="home-hint-bar">
          <Switch>
            <Match when={code()}>
              <button class="hint-chip" onClick={() => insertHint("@")}>
                <kbd>@</kbd> mention file
              </button>
              <button class="hint-chip" onClick={() => insertHint("/review")}>
                <kbd>/review</kbd> diff review
              </button>
              <button class="hint-chip" onClick={() => insertHint("/goal ")}>
                <kbd>/goal</kbd> run until done
              </button>
            </Match>
            <Match when={true}>
              <button class="hint-chip" onClick={() => insertHint("/goal ")}>
                <kbd>/goal</kbd> run until done
              </button>
              <button class="hint-chip" onClick={() => insertHint("/research ")}>
                <kbd>/research</kbd> cited report
              </button>
              <button class="hint-chip" onClick={() => insertHint("/brief ")}>
                <kbd>/brief</kbd> one-page brief
              </button>
              <span class="hint-note">Each chat gets its own folder · paste or drop images</span>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  )
}
