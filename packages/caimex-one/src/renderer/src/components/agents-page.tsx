import { createMemo, createResource, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js"
import { Failed, Placeholder } from "./list-state"
import { modelName } from "./pickers"
import { ACCESS, accessLabel, accessOf, rulesFor, type Access } from "../access"
import { automationThread, type Agent, type OwnAgent, type Session } from "../api"
import { faceOf, isOwnAgent, portraitURL, reachOf, reachRules, withoutReach, type Reach } from "../avatars"
import { matches, relativeTime } from "../format"
import { Icon, type IconName } from "../icons"
import { lookOf, nameFromID } from "../looks"
import { pickableRoles, roleHint, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { automationAgent, describeTrigger } from "./scheduled"

// Agents, the way a messaging app shows people: everyone you talk to down the side with
// their last conversation, the conversation in the middle, and who they are (personality,
// skills, connectors, every past conversation) on the right.

export function Avatar(props: { id: string; color?: string; size?: number; busy?: boolean }) {
  const face = () => faceOf(props.id, props.color)
  const size = () => props.size ?? 40
  return (
    <span
      class="avatar"
      classList={{ busy: props.busy, portrait: !!face().image }}
      style={{ "--face": face().color, width: `${size()}px`, height: `${size()}px` }}
    >
      <Show when={face().image} fallback={<Icon name={face().icon} size={Math.round(size() * 0.5)} />}>
        <img src={portraitURL(props.id, face().image!)} alt="" draggable={false} />
      </Show>
    </span>
  )
}

const displayName = (id: string) => (isOwnAgent(id) ? (lookOf(id).name ?? nameFromID(id)) : roleLabel(id))

export type AgentRow = { agent: Agent; latest?: Session; count: number; color?: string; custom: boolean }

type AgentStarter = { title: string; about: string; text: string; icon: IconName }

const ROLE_STARTERS: Record<string, AgentStarter[]> = {
  build: [
    { title: "Solve a task", about: "Work through files, scripts or commands", text: "Help me with ", icon: "wrench" },
    { title: "Create a visual", about: "Chart, diagram, poster or layout", text: "Design ", icon: "brush" },
    { title: "Run an autonomous goal", about: "Keep going until a target is met", text: "/goal ", icon: "flag" },
    { title: "Summarise a document", about: "Extract key decisions & actions", text: "Summarise ", icon: "file" },
  ],
  plan: [
    { title: "Design an architecture", about: "Trade-offs, risks & step-by-step plan", text: "Help me design ", icon: "compass" },
    { title: "Break down a project", about: "Milestones, dependencies & open questions", text: "Break down this project: ", icon: "book" },
    { title: "Compare approaches", about: "Evaluate options side by side", text: "Compare approaches for ", icon: "scale" },
    { title: "Review a proposal", about: "Find gaps, edge cases & blind spots", text: "Review this plan and find gaps: ", icon: "search" },
  ],
  research: [
    { title: "Write a cited report", about: "Search broadly and cross-check primary sources", text: "/research ", icon: "search" },
    { title: "One-page executive brief", about: "500 words on a company, product or market", text: "/brief ", icon: "file" },
    { title: "Side-by-side comparison", about: "Criteria table + trade-offs & recommendation", text: "/compare ", icon: "scale" },
    { title: "Verify facts & claims", about: "Check figures, dates and original sources", text: "Verify these claims with primary sources: ", icon: "check" },
  ],
  analyst: [
    { title: "Analyse a dataset", about: "Inspect columns, compute with scripts & report", text: "/analyse ", icon: "chart" },
    { title: "Reconcile figures", about: "Check totals, gaps, outliers & duplicates", text: "Reconcile and spot-check ", icon: "check" },
    { title: "Build a visual chart", about: "Turn numbers into an inline interactive chart", text: "Analyse and chart ", icon: "spark" },
    { title: "Explain a trend", about: "Break down drivers & period-over-period shifts", text: "Explain what is driving ", icon: "compass" },
  ],
  writer: [
    { title: "Draft an email or memo", about: "Plain words, clear asks, house style", text: "/draft ", icon: "pen" },
    { title: "Weekly status report", about: "Compile progress, blockers & next week", text: "/weekly-report ", icon: "clock" },
    { title: "Summarise for execs", about: "5 bullets, key details & implied decisions", text: "/summarise ", icon: "file" },
    { title: "Tighten & edit a draft", about: "Sharpen clarity, tone and structure", text: "Edit this draft so it is clearer and shorter:\n\n", icon: "spark" },
  ],
  ops: [
    { title: "Investigate an incident", about: "Correlate logs, timelines & root causes", text: "/incident ", icon: "shield" },
    { title: "Digest logs or alarms", about: "Group by signature, count & flag what matters", text: "/digest ", icon: "chart" },
    { title: "Draft a post-mortem", about: "Timeline, impact, root cause & follow-ups", text: "Write an incident summary for ", icon: "file" },
    { title: "Triage a noisy alert", about: "Check what changed and rank likely causes", text: "Help me triage this alert: ", icon: "wrench" },
  ],
}

function startersFor(row: AgentRow): AgentStarter[] {
  const preset = ROLE_STARTERS[row.agent.id]
  if (preset) return preset
  const name = displayName(row.agent.id)
  return [
    { title: "Start a task", about: `Hand work directly to ${name}`, text: "", icon: "spark" },
    { title: "Brainstorm ideas", about: "Explore angles, options and trade-offs", text: "Let's brainstorm ", icon: "bulb" },
    { title: "Review my work", about: "Get specific feedback and concrete fixes", text: "Review this and tell me how to improve it:\n\n", icon: "check" },
    { title: "Set an ongoing goal", about: "Keep working until the outcome is ready", text: "/goal ", icon: "flag" },
  ]
}

export function agentRows(ws: Workspace): AgentRow[] {
  const own = new Map(ws.ownAgents().map((agent) => [agent.id, agent]))
  return pickableRoles(ws.catalog().agents)
    .map((agent) => {
      const threads = ws.sessions.list.filter(
        (session) => (session.agent ?? "build") === agent.id && !ws.isSide(session.id),
      )
      const latest = threads.reduce<Session | undefined>(
        (best, session) => (!best || session.time.updated > best.time.updated ? session : best),
        undefined,
      )
      return {
        agent,
        latest,
        count: threads.length,
        color: own.get(agent.id)?.color,
        custom: own.has(agent.id),
      }
    })
    .sort((a, b) => (b.latest?.time.updated ?? 0) - (a.latest?.time.updated ?? 0))
}

// The list down the side, in place of the thread list.
export function AgentList(props: { ws: Workspace; onNew: () => void; extra?: JSX.Element }) {
  const ws = props.ws
  const [query, setQuery] = createSignal("")
  const rows = createMemo(() =>
    agentRows(ws).filter(
      (row) => !query() || matches(`${displayName(row.agent.id)} ${row.agent.description ?? ""}`, query()),
    ),
  )
  const customRows = createMemo(() => rows().filter((row) => row.custom))
  const builtInRows = createMemo(() => rows().filter((row) => !row.custom))

  const ContactRow = (item: { row: AgentRow }) => {
    const row = () => item.row
    const waiting = () => !!row().latest && ws.waiting().has(row().latest!.id)
    const busy = () => !!row().latest && ws.busy(row().latest!.id)
    const unread = () => !!row().latest && ws.unread().has(row().latest!.id)
    return (
      <button
        class="contact"
        data-ui="thread-row"
        classList={{ current: ws.agentFocus() === row().agent.id }}
        onClick={() => ws.focusAgent(row().agent.id)}
      >
        <Avatar id={row().agent.id} color={row().color} busy={busy()} />
        <span class="contact-text">
          <span class="contact-top">
            <span class="contact-name">{displayName(row().agent.id)}</span>
            <span class="contact-meta">
              <Show when={row().count > 0}>
                <span class="contact-count" title={`${row().count} ${row().count === 1 ? "conversation" : "conversations"}`}>
                  {row().count}
                </span>
              </Show>
              <span class="contact-time">{row().latest ? relativeTime(row().latest!.time.updated) : ""}</span>
            </span>
          </span>
          <span class="contact-bottom">
            <span class="contact-preview">
              <Switch fallback={row().latest ? ws.threadTitle(row().latest!.id) : roleHint(row().agent)}>
                <Match when={waiting()}>Needs your answer</Match>
                <Match when={busy()}>Working…</Match>
              </Switch>
            </span>
            <Show when={waiting() || unread()}>
              <span class="contact-badge" classList={{ alert: waiting() }} />
            </Show>
          </span>
        </span>
      </button>
    )
  }

  return (
    <>
      <div class="sidebar-head">
        <nav class="sidebar-menu" aria-label="Agents">
          <button class="sidebar-menu-row new-row" onClick={props.onNew}>
            <Icon name="plus" size={16} />
            <span>New agent</span>
          </button>
          {props.extra}
        </nav>
        <label class="search">
          <Icon name="search" size={14} />
          <input
            placeholder="Find an agent"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation()
                setQuery("")
                event.currentTarget.blur()
              }
            }}
          />
        </label>
      </div>
      <nav class="threads" data-ui="thread-list">
        <Show when={customRows().length > 0}>
          <div class="agent-group-label">Your agents</div>
          <For each={customRows()}>{(row) => <ContactRow row={row} />}</For>
        </Show>
        <Show when={builtInRows().length > 0}>
          <div class="agent-group-label">{customRows().length > 0 ? "Built-in specialists" : "Specialists"}</div>
          <For each={builtInRows()}>{(row) => <ContactRow row={row} />}</For>
        </Show>
        <Show when={rows().length === 0}>
          <Switch>
            <Match when={query()}>
              <p class="empty">No agents match "{query()}".</p>
            </Match>
            <Match when={ws.catalogFailed()}>
              <Failed what="Couldn't load agents from the Caimex service." onRetry={() => ws.refreshCatalog()} />
            </Match>
            <Match when={true}>
              <Placeholder label="Loading agents" />
            </Match>
          </Switch>
        </Show>
      </nav>
    </>
  )
}

// The middle and the right: a conversation with the agent in focus, and its profile.
export function AgentStage(props: {
  ws: Workspace
  conversation: (session: Session) => JSX.Element
  // The composer for a new conversation with the agent in focus.
  starter: (seed?: { text: string; at: number }) => JSX.Element
  onEdit: (agent: OwnAgent | undefined, base?: Agent) => void
  onNew: () => void
  // Open Automations to give this agent a routine.
  onAutomate: (agentID: string) => void
}) {
  const ws = props.ws
  const row = createMemo(() => agentRows(ws).find((item) => item.agent.id === ws.agentFocus()))
  // The profile is a column beside the conversation when there is room for both, and a
  // drawer over it when there isn't. Until it is toggled it follows the room: shown when
  // wide, hidden when narrow, so a narrow window never opens onto a squeezed thread.
  const [toggled, setToggled] = createSignal<boolean>()
  const [wide, setWide] = createSignal(true)
  const profile = () => toggled() ?? wide()
  const setProfile = (value: boolean) => setToggled(value)
  let observer: ResizeObserver | undefined
  const measure = (element: HTMLElement) => {
    observer?.disconnect()
    observer = new ResizeObserver(([entry]) => setWide(entry.contentRect.width >= 860))
    observer.observe(element)
  }
  onCleanup(() => observer?.disconnect())
  const open = createMemo(() => {
    const id = ws.agentFocus()
    if (!id) return undefined
    const picked = ws.current()
    if (picked && (picked.agent ?? "build") === id) return picked
    return undefined
  })

  return (
    <Show
      when={row()}
      fallback={
        <div class="agents-empty">
          <div class="agents-empty-inner">
            <h1>Your agents</h1>
            <p>
              Everyone you can hand work to, each with their own personality, skills and connections. Pick one on the
              left to talk, or make your own.
            </p>
            <button class="button primary" onClick={props.onNew}>
              Make an agent
            </button>
          </div>
        </div>
      }
    >
      {(current) => (
        <div class="agent-stage" classList={{ narrow: !wide() }} ref={measure}>
          <div class="agent-main">
            <header class="agent-head drag">
              <button class="agent-who nodrag" onClick={() => setProfile(!profile())}>
                <Avatar
                  id={current().agent.id}
                  color={current().color}
                  size={34}
                  busy={!!open() && ws.busy(open()!.id)}
                />
                <span class="agent-who-text">
                  <span class="agent-who-name">{displayName(current().agent.id)}</span>
                  <span class="agent-who-status">
                    {open() && ws.busy(open()!.id)
                      ? "Working…"
                      : open()
                        ? ws.threadTitle(open()!.id)
                        : roleHint(current().agent)}
                  </span>
                </span>
              </button>
              <span class="spacer" />
              <button class="ghost nodrag" title="New conversation" onClick={() => ws.select("new")}>
                <Icon name="plus" />
              </button>
              <button
                class="ghost nodrag"
                classList={{ on: profile() }}
                title="Profile, skills and conversations"
                onClick={() => setProfile(!profile())}
              >
                <Icon name="person" />
              </button>
            </header>
            <Show
              when={open()}
              fallback={
                <AgentIntro
                  ws={ws}
                  row={current()}
                  starter={props.starter}
                  onEdit={props.onEdit}
                />
              }
            >
              {(session) => props.conversation(session())}
            </Show>
          </div>
          <Show when={profile()}>
            <Profile ws={ws} row={current()} open={open()} onEdit={props.onEdit} onAutomate={props.onAutomate} />
          </Show>
        </div>
      )}
    </Show>
  )
}

// A new conversation with the agent: who it is, capabilities, tailored ways to start, and the composer.
function AgentIntro(props: {
  ws: Workspace
  row: AgentRow
  starter: (seed?: { text: string; at: number }) => JSX.Element
  onEdit: (agent: OwnAgent | undefined, base?: Agent) => void
}) {
  const ws = props.ws
  const [seed, setSeed] = createSignal<{ text: string; at: number }>()
  const own = createMemo(() => ws.ownAgents().find((agent) => agent.id === props.row.agent.id))
  const access = () => (own() ? accessOf({ permissions: withoutReach(own()!.permissions) }) : ws.access())
  const modelLabel = () => {
    const pinned = own()?.model
    if (pinned) return pinned.split("/").at(-1)!
    const def = ws.newModel()
    return modelName(ws.modelOf(def)?.name ?? def?.id ?? "Default model")
  }
  const recent = createMemo(() =>
    ws.sessions.list
      .filter((session) => (session.agent ?? "build") === props.row.agent.id && !ws.isSide(session.id))
      .sort((a, b) => b.time.updated - a.time.updated)
      .slice(0, 3),
  )

  return (
    <div class="agent-intro">
      <div class="agent-intro-inner">
        <div class="agent-intro-hero">
          <Avatar id={props.row.agent.id} color={props.row.color} size={68} />
          <h2>{displayName(props.row.agent.id)}</h2>
          <p class="agent-intro-bio">{roleHint(props.row.agent)}</p>
          <div class="agent-cap-strip">
            <span class="meta-pill">
              <Icon name="spark" size={12} />
              {modelLabel()}
            </span>
            <span class="meta-pill">
              <Icon name="shield" size={12} />
              {accessLabel(access())}
            </span>
            <Show when={own()}>
              <span class="meta-pill custom">Custom agent</span>
            </Show>
            <button
              class="meta-pill action"
              onClick={() => props.onEdit(own(), own() ? undefined : props.row.agent)}
            >
              <Icon name="pen" size={11} />
              {own() ? "Edit" : "Customise"}
            </button>
          </div>
        </div>

        <div class="agent-intro-composer">{props.starter(seed())}</div>

        <div class="agent-starters">
          <For each={startersFor(props.row)}>
            {(item) => (
              <button
                class="home-card compact"
                onClick={() => setSeed({ text: item.text, at: Date.now() })}
              >
                <span class="home-card-icon" style={{ "--accent": faceOf(props.row.agent.id, props.row.color).color }}>
                  <Icon name={item.icon} size={14} />
                </span>
                <span class="home-card-body">
                  <span class="home-card-title">{item.title}</span>
                  <span class="home-card-about">{item.about}</span>
                </span>
              </button>
            )}
          </For>
        </div>

        <Show when={recent().length > 0}>
          <section class="home-recent agent-recent">
            <div class="home-recent-head">
              <span>Recent with {displayName(props.row.agent.id)}</span>
            </div>
            <div class="home-recent-list">
              <For each={recent()}>
                {(session) => (
                  <button class="home-recent-row" onClick={() => ws.select(session.id)}>
                    <span
                      class="home-recent-dot"
                      classList={{ waiting: ws.waiting().has(session.id), busy: ws.busy(session.id) }}
                    />
                    <span class="truncate">{ws.threadTitle(session.id)}</span>
                    <span class="home-recent-time">{relativeTime(session.time.updated)}</span>
                  </button>
                )}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </div>
  )
}

function Profile(props: {
  ws: Workspace
  row: AgentRow
  open: Session | undefined
  onEdit: (agent: OwnAgent | undefined, base?: Agent) => void
  onAutomate: (agentID: string) => void
}) {
  const ws = props.ws
  const id = () => props.row.agent.id
  // What this agent does on its own: the prompt automations whose thread it runs.
  const [automations] = createResource(
    () => id(),
    () =>
      ws
        .api()
        .automations()
        .catch(() => []),
  )
  const routines = createMemo(() =>
    (automations.latest ?? []).filter(
      (job) => job.status !== "done" && automationAgent(job, ws.sessions.list) === id(),
    ),
  )
  const isRoutine = (session: Session) => !!(session.metadata as { caimexJob?: unknown } | undefined)?.caimexJob
  const own = () => ws.ownAgents().find((agent) => agent.id === id())
  const [servers] = createResource(() =>
    ws
      .api()
      .mcp()
      .catch(() => []),
  )
  const [skills] = createResource(
    () => ws.places()?.chat,
    (directory) =>
      ws
        .api()
        .skills(directory)
        .catch(() => []),
  )
  const serverNames = () => (servers.error ? [] : (servers.latest ?? [])).map((server) => server.name)
  const reach = () => reachOf(own()?.permissions, serverNames())
  const conversations = createMemo(() =>
    ws.sessions.list
      .filter((session) => (session.agent ?? "build") === id())
      .sort((a, b) => b.time.updated - a.time.updated),
  )

  async function saveReach(next: Reach) {
    const agent = own()
    if (!agent) return
    await window.caimex.agents.save({
      ...agent,
      permissions: [...withoutReach(agent.permissions), ...reachRules(next)],
    })
    ws.refreshCatalog()
  }
  async function setAccess(access: Access) {
    const agent = own()
    if (!agent) return
    await window.caimex.agents.save({ ...agent, permissions: [...rulesFor(access), ...reachRules(reach())] })
    ws.refreshCatalog()
  }

  return (
    <aside class="agent-profile" data-ui="agent-profile">
      <div class="profile-top">
        <Avatar id={id()} color={props.row.color} size={80} />
        <h2>{displayName(id())}</h2>
        <p>{roleHint(props.row.agent)}</p>
        <div class="profile-top-actions">
          <Show when={props.open}>
            <button class="button primary" onClick={() => ws.select("new")}>
              New chat
            </button>
          </Show>
          <Show
            when={own()}
            fallback={
              <button class="button" onClick={() => props.onEdit(undefined, props.row.agent)}>
                Customise
              </button>
            }
          >
            <button class="button" onClick={() => props.onEdit(own())}>
              Edit personality
            </button>
          </Show>
        </div>
      </div>

      <Show when={own()?.model}>
        <section class="profile-section">
          <h3>Pinned model</h3>
          <span class="meta-pill">{own()!.model!.split("/").at(-1)}</span>
        </section>
      </Show>

      <Show when={own()?.system}>
        <section class="profile-section">
          <h3>Personality</h3>
          <p class="profile-quote">{own()!.system}</p>
        </section>
      </Show>

      <Show when={own()}>
        <section class="profile-section">
          <h3>Without asking, it may</h3>
          <div class="filters">
            <For each={ACCESS}>
              {(item) => (
                <button
                  aria-selected={accessOf({ permissions: withoutReach(own()!.permissions) }) === item.id}
                  title={item.detail}
                  onClick={() => void setAccess(item.id)}
                >
                  {item.label}
                </button>
              )}
            </For>
          </div>
        </section>

        <section class="profile-section">
          <h3>Connectors</h3>
          <Show
            when={serverNames().length}
            fallback={<p class="lib-hint">No tools connected yet. Add some under Library → Connections.</p>}
          >
            <For each={serverNames()}>
              {(server) => {
                const on = () => !reach().blockedServers.includes(server)
                return (
                  <label class="reach-row">
                    <span>{server}</span>
                    <input
                      type="checkbox"
                      checked={on()}
                      onChange={() =>
                        void saveReach({
                          ...reach(),
                          blockedServers: on()
                            ? [...reach().blockedServers, server]
                            : reach().blockedServers.filter((item) => item !== server),
                        })
                      }
                    />
                  </label>
                )
              }}
            </For>
          </Show>
        </section>

        <section class="profile-section">
          <h3>Skills</h3>
          <label class="reach-row">
            <span>Every skill</span>
            <input
              type="checkbox"
              checked={reach().skills === "all"}
              onChange={() => void saveReach({ ...reach(), skills: reach().skills === "all" ? [] : "all" })}
            />
          </label>
          <Show when={reach().skills !== "all"}>
            <div class="reach-list">
              <For each={skills.error ? [] : (skills.latest ?? [])}>
                {(skill) => {
                  const chosen = () => (reach().skills as string[]).includes(skill.id ?? skill.name)
                  return (
                    <label class="reach-row small">
                      <span>{skill.name}</span>
                      <input
                        type="checkbox"
                        checked={chosen()}
                        onChange={() => {
                          const list = reach().skills as string[]
                          const key = skill.id ?? skill.name
                          void saveReach({
                            ...reach(),
                            skills: chosen() ? list.filter((item) => item !== key) : [...list, key],
                          })
                        }}
                      />
                    </label>
                  )
                }}
              </For>
            </div>
          </Show>
        </section>
      </Show>

      <section class="profile-section">
        <h3 class="profile-section-head">
          <span>
            Automations <span class="count">{routines().length}</span>
          </span>
          <button class="ghost small" title={`Give ${displayName(id())} a routine`} onClick={() => props.onAutomate(id())}>
            <Icon name="plus" size={13} />
            Add
          </button>
        </h3>
        <For each={routines()}>
          {(job) => (
            <button
              class="profile-thread"
              classList={{ paused: job.status !== "active" }}
              title={job.status === "paused" ? "Paused" : "Open its thread"}
              onClick={() => {
                const thread = automationThread(job)
                if (thread) ws.select(thread)
              }}
            >
              <Icon name="clock" size={13} />
              <span class="truncate">{job.name || "Automation"}</span>
              <span class="contact-time">{job.status === "paused" ? "Paused" : describeTrigger(job.trigger)}</span>
            </button>
          )}
        </For>
        <Show when={!routines().length}>
          <p class="lib-hint">
            Nothing on a schedule. A routine lets {displayName(id())} work while you're away, like a morning brief or
            keeping an eye on something.
          </p>
        </Show>
      </section>

      <section class="profile-section">
        <h3>
          Conversations <span class="count">{conversations().length}</span>
        </h3>
        <For each={conversations().slice(0, 50)}>
          {(session) => (
            <button
              class="profile-thread"
              classList={{ current: props.open?.id === session.id }}
              onClick={() => ws.select(session.id)}
            >
              <Show when={isRoutine(session)}>
                <Icon name="clock" size={12} />
              </Show>
              <span class="truncate">{ws.threadTitle(session.id)}</span>
              <span class="contact-time">{relativeTime(session.time.updated)}</span>
            </button>
          )}
        </For>
        <Show when={!conversations().length}>
          <p class="lib-hint">None yet.</p>
        </Show>
      </section>
    </aside>
  )
}

export const nameOf = displayName
