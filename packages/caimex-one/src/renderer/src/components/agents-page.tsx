import { createMemo, createResource, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js"
import { ACCESS, accessOf, rulesFor, type Access } from "../access"
import type { Agent, OwnAgent, Session } from "../api"
import { faceOf, isOwnAgent, portraitURL, reachOf, reachRules, withoutReach, type Reach } from "../avatars"
import { matches, relativeTime } from "../format"
import { Icon } from "../icons"
import { lookOf, nameFromID } from "../looks"
import { pickableRoles, roleHint, roleLabel } from "../threads"
import type { Workspace } from "../workspace"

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

export type AgentRow = { agent: Agent; latest?: Session; count: number; color?: string }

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
      return { agent, latest, count: threads.length, color: own.get(agent.id)?.color }
    })
    .sort((a, b) => (b.latest?.time.updated ?? 0) - (a.latest?.time.updated ?? 0))
}

// The list down the side, in place of the thread list.
export function AgentList(props: { ws: Workspace; onNew: () => void }) {
  const ws = props.ws
  const [query, setQuery] = createSignal("")
  const rows = createMemo(() =>
    agentRows(ws).filter(
      (row) => !query() || matches(`${displayName(row.agent.id)} ${row.agent.description ?? ""}`, query()),
    ),
  )
  return (
    <>
      <div class="sidebar-head">
        <button class="new-thread" onClick={props.onNew}>
          <Icon name="plus" size={15} />
          New agent
        </button>
        <label class="search">
          <Icon name="search" size={14} />
          <input placeholder="Find an agent" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
      </div>
      <nav class="threads" data-ui="thread-list">
        <For each={rows()}>
          {(row) => {
            const waiting = () => !!row.latest && ws.waiting().has(row.latest.id)
            const busy = () => !!row.latest && ws.busy(row.latest.id)
            const unread = () => !!row.latest && ws.unread().has(row.latest.id)
            return (
              <button
                class="contact"
                data-ui="thread-row"
                classList={{ current: ws.agentFocus() === row.agent.id }}
                onClick={() => ws.focusAgent(row.agent.id)}
              >
                <Avatar id={row.agent.id} color={row.color} busy={busy()} />
                <span class="contact-text">
                  <span class="contact-top">
                    <span class="contact-name">{displayName(row.agent.id)}</span>
                    <span class="contact-time">{row.latest ? relativeTime(row.latest.time.updated) : ""}</span>
                  </span>
                  <span class="contact-bottom">
                    <span class="contact-preview">
                      <Switch fallback={row.latest ? ws.threadTitle(row.latest.id) : roleHint(row.agent)}>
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
          }}
        </For>
      </nav>
    </>
  )
}

// The middle and the right: a conversation with the agent in focus, and its profile.
export function AgentStage(props: {
  ws: Workspace
  conversation: (session: Session) => JSX.Element
  // The composer for a new conversation with the agent in focus.
  starter: () => JSX.Element
  onEdit: (agent: OwnAgent | undefined, base?: Agent) => void
  onNew: () => void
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
            <Show when={open()} fallback={<AgentIntro row={current()} composer={props.starter()} />}>
              {(session) => props.conversation(session())}
            </Show>
          </div>
          <Show when={profile()}>
            <Profile ws={ws} row={current()} open={open()} onEdit={props.onEdit} />
          </Show>
        </div>
      )}
    </Show>
  )
}

// A new conversation with the agent: who it is, a few ways to start, and the composer.
function AgentIntro(props: { row: AgentRow; composer: JSX.Element }) {
  return (
    <div class="agent-intro">
      <Avatar id={props.row.agent.id} color={props.row.color} size={72} />
      <h2>{displayName(props.row.agent.id)}</h2>
      <p>{roleHint(props.row.agent)}</p>
      <div class="agent-intro-composer">{props.composer}</div>
    </div>
  )
}

function Profile(props: {
  ws: Workspace
  row: AgentRow
  open: Session | undefined
  onEdit: (agent: OwnAgent | undefined, base?: Agent) => void
}) {
  const ws = props.ws
  const id = () => props.row.agent.id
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
        <Avatar id={id()} color={props.row.color} size={84} />
        <h2>{displayName(id())}</h2>
        <p>{roleHint(props.row.agent)}</p>
        <Show
          when={own()}
          fallback={
            <button class="button" onClick={() => props.onEdit(undefined, props.row.agent)}>
              Make my own version
            </button>
          }
        >
          <button class="button" onClick={() => props.onEdit(own())}>
            Edit personality
          </button>
        </Show>
      </div>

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
