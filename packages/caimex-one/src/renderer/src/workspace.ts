import { batch, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import {
  isAssistant,
  isInterruption,
  isUser,
  type Agent,
  type Api,
  type DaemonEvent,
  type Model,
  type OwnAgent,
  type ModelRef,
  type PermissionReply,
  type Places,
  type Session,
  type SignInAttempt,
} from "./api"
import { accessOf, rulesFor, type Access } from "./access"
import { createCommands } from "./commands"
import { prefs } from "./prefs"
import { dispatchVoiceEvent } from "./components/voice"
import { createConversations, eventSession, isBusy, isRequestEvent, type Attachment } from "./conversations"
import { firstLine, folderName } from "./format"
import { continuePrompt, GOAL_ROUNDS, goalPrompt, parseGoalCommand, verdict, withoutMarkers, type Goal } from "./goals"
import { isChatModel } from "./models"
import { DEFAULT_ROLE, kindOf, untitled, type Kind } from "./threads"
import { local } from "./keys"

export const NEW = "new"
export type View = Kind | "agents"

const RUN_EDGES = new Set([
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.cancelled",
  "session.step.started",
  "session.step.ended",
  "session.step.failed",
  "session.tool.failed",
  "session.permission.replied",
  "session.form.replied",
])

function stored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Storage can be unavailable; the app keeps working for this run.
  }
}

export type Workspace = ReturnType<typeof createWorkspace>

export type SignInFlow =
  | { stage: "starting" }
  | { stage: "waiting"; attempt: SignInAttempt; code?: string; site?: string }
  | { stage: "done" }
  | { stage: "failed"; message: string }

// The gateway's instructions read "Open <site> on any device and enter code: <code>".
// The code is shown large so it can be checked against the browser; the site is for
// signing in from another device.
export function readDeviceCode(instructions: string) {
  return {
    code: /code:\s*([A-Z0-9][A-Z0-9-]{3,})/i.exec(instructions)?.[1],
    site: /Open\s+(\S+)/.exec(instructions)?.[1]?.replace(/^https?:\/\//, ""),
  }
}

// Everything the window knows, and everything it can do. Components read from here and
// call these actions; none of them talk to the daemon on their own.
export function createWorkspace(api: () => Api, reconnect: () => void) {
  const conversations = createConversations(api)
  const commands = createCommands(api)
  const [places] = createResource<Places>(() => window.caimex.places.info())
  const [sessions, setSessions] = createStore<{ list: Session[]; loaded: boolean }>({ list: [], loaded: false })
  const [catalog, setCatalog] = createSignal<{ models: Model[]; agents: Agent[]; fallback?: ModelRef }>({
    models: [],
    agents: [],
  })
  const [catalogFailed, setCatalogFailed] = createSignal(false)
  const [signedIn, setSignedIn] = createSignal<boolean>()
  // The Caimex sign-in in use: every stored Caimex credential (signing out removes them
  // all, or an older one would quietly take over) and a label worth showing. The service
  // labels credentials "Caimex", "Caimex 2"…, so only an email-like label is shown.
  const [account, setAccount] = createSignal<{ ids: string[]; label?: string }>()
  // A sign-in in progress, shown by the sign-in screen or dialog (components/sign-in.tsx).
  const [signInFlow, setSignInFlow] = createSignal<SignInFlow>()
  // "Not now" on the welcome screen: the app opens without it until the next sign-out.
  const [signInSkipped, setSignInSkipped] = createSignal<boolean>(stored("one.signin.skipped", false))
  let signInRun = 0
  // The person's own agents (Library → Agents), as kept in the service config.
  const [ownAgents, setOwnAgents] = createSignal<OwnAgent[]>([])
  const [online, setOnline] = createSignal<boolean>()
  const [version, setVersion] = createSignal<string>()
  const [active, setActive] = createSignal<ReadonlySet<string>>(new Set())
  const [parked, setWaiting] = createSignal<ReadonlySet<string>>(new Set())
  const [unread, setUnread] = createSignal<ReadonlySet<string>>(new Set())
  const [selected, setSelected] = createSignal<string>(stored("one.selected", NEW))
  // A thread's name until the daemon gives it one: the first line of what was asked.
  const [titles, setTitles] = createStore<Record<string, string>>(stored("one.titles", {}))
  createEffect(() => store("one.titles", Object.fromEntries(Object.entries(titles).slice(-200))))
  const [notice, setNotice] = createSignal<{ text: string; action?: { label: string; run: () => void } }>()
  // Something that needs a deliberate yes before it happens.
  const [confirming, setConfirming] = createSignal<{
    title: string
    body: string
    action: string
    danger?: boolean
    run: () => void
  }>()
  // Standing objectives, by thread. One left armed when the app closed comes back
  // paused: nothing should start working the moment a window opens.
  const [goals, setGoals] = createStore<Record<string, Goal>>(
    Object.fromEntries(
      Object.entries(stored<Record<string, Goal>>("one.goals", {})).map(([id, goal]) => [
        id,
        goal.state === "active" ? { ...goal, state: "paused" as const, note: "Paused when the app was closed" } : goal,
      ]),
    ),
  )
  createEffect(() => store("one.goals", JSON.parse(JSON.stringify(goals))))
  const [access, setAccess] = createSignal<Access>(prefs.defaultAccess)
  // Whether the service runs goals itself (its goal plugin, newer than 2.2.0). When it
  // does, the app only shows and steers them; otherwise the app's own loop drives them.
  const [serviceGoals, setServiceGoals] = createSignal<boolean>()
  async function refreshGoal(id: string) {
    const goal = await api()
      .goal(id)
      .catch(() => null)
    if (goal === undefined) return setServiceGoals(false)
    setServiceGoals(true)
    if (!goal) {
      if (goals[id]) setGoals(produce((all) => void delete all[id]))
      return
    }
    setGoals(id, {
      objective: goal.objective,
      state: goal.status === "complete" ? "done" : goal.status,
      rounds: Math.max(0, goal.rounds - 1),
      note: goal.reason,
    })
  }
  const [starting, setStarting] = createSignal(false)

  // What the start page is set to. The model choice sticks across threads.
  const [role, setRole] = createSignal<string>(prefs.defaultRole || DEFAULT_ROLE)
  // Which tab is showing, and for Code, which project a new thread works in.
  // Chat and Code hold threads by kind; Agents shows the same threads by who they are with.
  const [tab, setTabSignal] = createSignal<View>(
    (["chat", "code", "agents"] as const).find((view) => view === stored<View>("one.tab", "chat")) ?? "chat",
  )
  const [agentFocus, setAgentFocus] = createSignal<string | undefined>(stored("one.agent", undefined))
  const [project, setProject] = createSignal<string | undefined>(stored<string | undefined>("one.project", undefined))
  const setTab = (next: View) => {
    setTabSignal(next)
    store("one.tab", next)
  }
  const chooseProject = (directory: string | undefined) => {
    setProject(directory)
    store("one.project", directory)
  }
  const [preferredModel, setPreferredModel] = createSignal<ModelRef | undefined>(stored("one.model", undefined))

  const notify = (input: { title: string; body: string; sessionID: string }) => {
    if (prefs.notify) window.caimex.notify(input)
  }
  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  function say(text: string, action?: { label: string; run: () => void }) {
    setNotice({ text, action })
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => setNotice(undefined), action ? 9000 : 6000)
  }
  const fail = (error: unknown) => say(error instanceof Error ? error.message : String(error))

  // Text put into a thread's composer from elsewhere: a quoted passage, or the message
  // being edited after a rewind. `append` adds to what is there.
  const [seed, setSeed] = createSignal<{ id: string; text: string; append: boolean; at: number }>()

  // Pinned threads stay at the top; snoozed ones leave the list until their time comes.
  // Both are this window's own arrangement, so they live here rather than in the service.
  type Marks = { pinned: Record<string, number>; snoozed: Record<string, number> }
  const [marks, setMarks] = createStore<Marks>(stored("one.marks", { pinned: {}, snoozed: {} }))
  const saveMarks = () => store("one.marks", { pinned: { ...marks.pinned }, snoozed: { ...marks.snoozed } })
  // Ticks once a minute so a snooze ends without anything else happening.
  const [minute, setMinute] = createSignal(Date.now())
  const snoozedUntil = (id: string) => {
    const until = marks.snoozed[id]
    return until && until > minute() ? until : undefined
  }

  // ---- loading -------------------------------------------------------------------
  async function refreshSessions() {
    const list = await api()
      .sessions()
      .catch(() => undefined)
    if (!list) return
    // Sub-agents run as child sessions. They are the parent's working, not threads.
    setSessions(
      "list",
      reconcile(
        list.filter((session) => !session.parentID),
        { key: "id" },
      ),
    )
    setSessions("loaded", true)
  }
  let listTimer: ReturnType<typeof setTimeout> | undefined
  const refreshSessionsSoon = () => {
    clearTimeout(listTimer)
    listTimer = setTimeout(() => void refreshSessions(), 200)
  }

  // A service that has just started can refuse these for a moment. A failed look is
  // tried again a few times, then left for the person to retry (see `catalogFailed`).
  let catalogRetry: ReturnType<typeof setTimeout> | undefined
  async function refreshCatalog(attempt = 0): Promise<void> {
    clearTimeout(catalogRetry)
    let failed = false
    const [models, agents, fallback, own] = await Promise.all([
      api()
        .models()
        .catch(() => ((failed = true), [] as Model[])),
      api()
        .agents()
        .catch(() => ((failed = true), [] as Agent[])),
      api()
        .defaultModel()
        .catch(() => undefined),
      window.caimex.agents.list().catch(() => [] as OwnAgent[]),
    ])
    setOwnAgents(own)
    // Keep what an earlier look found rather than emptying the lists on a failed one.
    setCatalog((before) => ({
      models: failed && !models.length ? before.models : models.filter(isChatModel),
      agents: failed && !agents.length ? before.agents : agents,
      fallback: fallback ? { id: fallback.id, providerID: fallback.providerID } : before.fallback,
    }))
    setCatalogFailed(failed)
    if (failed && attempt < 5) catalogRetry = setTimeout(() => void refreshCatalog(attempt + 1), 1000 * 2 ** attempt)
  }

  // A daemon that has just started can 404 the account for a moment, or list it before
  // its credentials, so "not signed in" is only believed after a few looks.
  async function refreshAccount(attempt = 0): Promise<void> {
    const integration = await api()
      .integration()
      .catch(() => undefined)
    const connected = !!integration && integration.connections.length > 0
    if (connected) {
      const ids = integration.connections.flatMap((item) => (item.type === "credential" ? [item.id] : []))
      const active = integration.connections[0]
      const label = active?.type === "credential" ? active.label : undefined
      setAccount({ ids, label: label?.includes("@") ? label : undefined })
      return void setSignedIn(true)
    }
    setAccount(undefined)
    if (attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      return refreshAccount(attempt + 1)
    }
    setSignedIn(false)
  }

  let pulseTimer: ReturnType<typeof setTimeout> | undefined
  const asked = new Set<string>()
  // Which threads are running and which are parked on a question. Debounced: a burst
  // of events should cost one round of requests.
  const refreshPulse = () => {
    clearTimeout(pulseTimer)
    pulseTimer = setTimeout(async () => {
      const running = await api()
        .active()
        .catch(() => undefined)
      if (!running) return
      // Open requests are listed per thread, so ask about the ones that could have
      // any: those mid-run, and those an event has named.
      const candidates = [...new Set([...running, ...asked])]
      const parked = await Promise.all(
        candidates.map(async (id) =>
          (await api()
            .hasRequests(id)
            .catch(() => false))
            ? id
            : undefined,
        ),
      )
      for (const id of asked) if (!parked.includes(id)) asked.delete(id)
      settleActive(new Set(running))
      settleWaiting(new Set(parked.filter((id): id is string => !!id)))
    }, 250)
  }

  const threadTitle = (id: string) => {
    const session = sessions.list.find((item) => item.id === id)
    if (session && !untitled(session)) return session.title!
    if (titles[id]) return titles[id]
    const asked = conversations.state[id]?.messages.find(isUser)
    return asked ? firstLine(asked.text) || "New thread" : "New thread"
  }

  // A run that ends while nobody is looking is news: mark it and say so.
  function settleActive(next: ReadonlySet<string>) {
    const before = active()
    setActive(next)
    for (const id of before) {
      if (next.has(id)) continue
      refreshSessionsSoon()
      if (serviceGoals() && goals[id]) void refreshGoal(id)
      // A thread with an armed goal goes straight into its next round; that is not
      // news until the goal itself ends.
      if (goals[id]?.state === "active" && serviceGoals() === false) {
        void advanceGoal(id)
        continue
      }
      if (id === selected() && document.hasFocus()) continue
      if (id !== selected()) setUnread(new Set([...unread(), id]))
      if (!waiting().has(id)) notify({ title: threadTitle(id), body: "Finished", sessionID: id })
    }
  }
  function settleWaiting(next: ReadonlySet<string>) {
    const before = parked()
    setWaiting(next)
    for (const id of next)
      if (!before.has(id)) notify({ title: threadTitle(id), body: "Needs your answer", sessionID: id })
  }

  // ---- goals --------------------------------------------------------------------
  // Called when a run ends in a thread with an armed goal: read what the reply said
  // about the goal, and either finish, stop, or start the next round.
  async function advanceGoal(id: string) {
    await conversations.load(id, { directory: session(id)?.location.directory })
    // The last events of a run can trail its end by a moment.
    await new Promise((resolve) => setTimeout(resolve, 700))
    const goal = goals[id]
    const conversation = conversations.state[id]
    if (!goal || goal.state !== "active" || conversation?.status !== "ready") return
    // Still going, parked on the person, or about to pick up something they queued.
    if (active().has(id) || waiting().has(id) || conversation.held.length > 0) return
    const lastAsked = conversation.messages.findLastIndex(isUser)
    const steps = conversation.messages.slice(lastAsked + 1).filter(isAssistant)
    if (steps.length === 0) return
    const end = (state: Goal["state"], note: string | undefined, news: string) => {
      setGoals(id, { state, note })
      if (id !== selected()) setUnread(new Set([...unread(), id]))
      notify({ title: threadTitle(id), body: news, sessionID: id })
    }
    const failed = steps.findLast((step) => step.error)?.error
    if (failed)
      return end(
        "paused",
        isInterruption(failed) ? "Stopped" : (failed.message ?? "The run failed"),
        "Goal paused: the run stopped",
      )
    const said = steps
      .flatMap((step) => step.content)
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
    const outcome = verdict(said)
    if (outcome?.state === "done") return end("done", undefined, "Goal complete")
    if (outcome) return end("blocked", outcome.note, `Goal blocked${outcome.note ? `: ${outcome.note}` : ""}`)
    if (goal.rounds >= GOAL_ROUNDS)
      return end("blocked", `Stopped after ${GOAL_ROUNDS} rounds without finishing`, "Goal stopped: round limit")
    await nextRound(id)
  }

  async function nextRound(id: string) {
    const goal = goals[id]
    if (!goal) return
    setGoals(id, "rounds", goal.rounds + 1)
    markActive(id)
    await conversations.send(id, continuePrompt(goal.objective, goal.rounds + 1)).catch((error) => {
      setGoals(id, { state: "paused", note: error instanceof Error ? error.message : String(error) })
    })
    refreshPulse()
  }

  // Parked threads the daemon reported, plus any open here that show a request.
  const waiting = createMemo<ReadonlySet<string>>(() => {
    const ids = new Set(parked())
    for (const [id, conversation] of Object.entries(conversations.state))
      if (conversation.questions.length + conversation.permissions.length > 0) ids.add(id)
      else if (conversation.status === "ready") ids.delete(id)
    return ids
  })

  // ---- reading -------------------------------------------------------------------
  const session = (id: string) => sessions.list.find((item) => item.id === id)
  const current = createMemo(() => (selected() === NEW ? undefined : session(selected())))
  const conversation = createMemo(() => (selected() === NEW ? undefined : conversations.state[selected()]))
  const busy = (id: string) => isBusy(conversations.state[id], active().has(id))
  const kind = (item: Session): Kind => kindOf(item, places())
  const modelOf = (ref: ModelRef | undefined) =>
    ref && catalog().models.find((model) => model.id === ref.id && model.providerID === ref.providerID)
  const newModel = createMemo<ModelRef | undefined>(() => {
    const wanted = preferredModel()
    if (wanted && modelOf(wanted)) return wanted
    // Nothing chosen yet: the model that last finished a run is a safer bet than the
    // service's default, which may belong to a provider this person has no key for.
    const proven = [...sessions.list]
      .sort((a, b) => b.time.updated - a.time.updated)
      .find((item) => (item as { outcome?: string }).outcome === "succeeded" && modelOf(item.model))
    return proven?.model ?? catalog().fallback
  })

  // Folders worth offering: wherever threads have run lately, newest first.
  const recentFolders = createMemo(() => {
    const info = places()
    const seen = new Map<string, number>()
    for (const item of sessions.list) {
      const directory = item.location.directory
      if (!info || kindOf({ location: item.location }, info) !== "code") continue
      seen.set(directory, Math.max(seen.get(directory) ?? 0, item.time.updated))
    }
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([directory]) => directory)
  })

  // How full the model's window is, from the last step that reported usage.
  const context = createMemo(() => {
    const messages = conversation()?.messages ?? []
    const last = messages.findLast((message) => isAssistant(message) && message.tokens)
    if (!last || !isAssistant(last) || !last.tokens) return undefined
    const used = last.tokens.input + last.tokens.cache.read + last.tokens.cache.write + last.tokens.output
    const limit = modelOf(current()?.model)?.limit?.context
    return { used, limit, fraction: limit ? Math.min(1, used / limit) : undefined }
  })

  // ---- acting --------------------------------------------------------------------
  function select(id: string) {
    setSelected(id)
    store("one.selected", id)
    if (id === NEW) return
    // Opening a thread shows the tab it belongs to; on the Agents page it stays there and
    // brings its agent into focus instead.
    const opened = session(id)
    if (opened && tab() === "agents") {
      setAgentFocus(opened.agent ?? "build")
      store("one.agent", opened.agent ?? "build")
    } else if (opened) setTab(kind(opened))
    if (unread().has(id)) setUnread(new Set([...unread()].filter((item) => item !== id)))
    void conversations.load(id, { directory: session(id)?.location.directory })
    if (serviceGoals() !== false) void refreshGoal(id)
  }

  async function start(text: string, files: Attachment[]) {
    if (starting()) return
    setStarting(true)
    try {
      const info = places() ?? (await window.caimex.places.info())
      // Code works in a project; without one there is nothing to start in yet.
      let folder = tab() === "code" ? project() : undefined
      if (tab() === "code" && !folder) {
        folder = await window.caimex.pickFolder()
        if (!folder) return say("Choose the project this should work in")
        chooseProject(folder)
      }
      // "/goal …" on the start page opens a thread with that goal already armed.
      const command = parseGoalCommand(text)
      const objective = command?.verb === "set" ? command.objective : undefined
      if (command && !objective) return say("Say what the goal is: /goal followed by what you want done")
      const asked = objective
        ? { text: serviceGoals() ? objective : goalPrompt(objective), agent: undefined }
        : await commands.resolve(text, folder ?? info.chat)
      const agent = asked.agent ?? (tab() === "agents" ? (agentFocus() ?? role()) : role())
      const name = objective ?? text
      // Every chat gets a folder of its own: whatever it makes (a report, an image, a
      // design) has somewhere to go, and chats never trip over each other's files.
      const directory = folder ?? (await window.caimex.places.newTask(firstLine(name, 40) || "chat"))
      const fresh = !sessions.list.some((item) => item.location.directory === directory)
      // An agent of the person's own with its own model talks with that model.
      const ownModel = ownAgents().find((item) => item.id === agent)?.model
      const created = await api().createSession({
        directory,
        agent,
        model: ownModel ? undefined : newModel(),
        permissions: rulesFor(access()),
      })
      batch(() => {
        if (objective && !serviceGoals()) setGoals(created.id, { objective, state: "active", rounds: 0 })
        setAccess(prefs.defaultAccess)
        setTitles(created.id, firstLine(name) || "New thread")
        setSessions("list", (list) => [created, ...list.filter((item) => item.id !== created.id)])
        setRole(prefs.defaultRole || DEFAULT_ROLE)
      })
      await conversations.load(created.id)
      select(created.id)
      markActive(created.id)
      if (objective && serviceGoals()) {
        // The service names the thread, sends the kickoff and runs the rounds itself.
        await api().command(created.id, "goal", objective)
        await refreshGoal(created.id)
        // The kickoff is a notice the live event stream doesn't carry; read it back.
        await conversations.load(created.id, { force: true })
      } else await conversations.send(created.id, asked.text, { files, fresh: fresh ? { directory } : undefined })
      refreshPulse()
    } catch (error) {
      fail(error)
    } finally {
      setStarting(false)
    }
  }

  const markActive = (id: string) => {
    if (!active().has(id)) setActive(new Set([...active(), id]))
  }

  // `later`: sent while the thread is working, hold it until the run has finished
  // instead of having it read at the next step.
  // Side chats: a copy of a thread, kept out of the list and shown in the side panel,
  // to ask about the work without disturbing it. One per thread, reused until closed.
  const [sides, setSides] = createStore<Record<string, string>>(stored("one.sides", {}))
  const saveSides = () => store("one.sides", { ...sides })
  const [sideAt, setSideAt] = createSignal(0)
  const isSide = (id: string) => Object.values(sides).includes(id)
  async function openSide(parent: string, question?: string) {
    try {
      let side = sides[parent]
      if (!side || !session(side)) {
        const here = session(parent)
        // An empty thread can't be copied; its side chat simply starts fresh in its folder.
        const empty = !(conversations.state[parent]?.messages ?? []).length
        const copy =
          empty && here
            ? await api().createSession({ directory: here.location.directory, model: here.model, agent: here.agent })
            : await api().fork(parent)
        setTitles(copy.id, `On the side: ${threadTitle(parent)}`)
        side = copy.id
        setSides(parent, side)
        saveSides()
        await refreshSessions()
      }
      const directory = session(side)?.location.directory
      await conversations.load(side, { force: true, directory })
      setSideAt(Date.now())
      if (question?.trim()) await send(side, question.trim(), [])
    } catch (error) {
      fail(error)
    }
  }

  async function send(id: string, text: string, files: Attachment[], later = false) {
    const aside = /^\/(?:btw|side)\s+([\s\S]+)/.exec(text.trim())
    if (aside && !isSide(id)) return openSide(id, aside[1])
    try {
      const command = parseGoalCommand(text)
      if (command) return goalCommand(id, command)
      const running = active().has(id)
      const asked = await commands.resolve(text, session(id)?.location.directory)
      if (asked.agent && asked.agent !== session(id)?.agent) await api().setAgent(id, asked.agent)
      markActive(id)
      await conversations.send(id, asked.text, { files, delivery: running ? (later ? "queue" : "steer") : undefined })
      refreshPulse()
    } catch (error) {
      fail(error)
      refreshPulse()
    }
  }

  // With the service's goal plugin, every change is a `/goal` command and the thread's
  // goal is read back from the service; the app never keeps its own copy.
  const serviceCommand = (id: string, text: string) => {
    markActive(id)
    void api()
      .command(id, "goal", text)
      .then(() => refreshGoal(id))
      .then(() => conversations.load(id, { force: true }))
      .then(refreshPulse)
      .catch(fail)
  }
  function setGoal(id: string, objective: string) {
    if (serviceGoals()) return serviceCommand(id, objective)
    setGoals(id, { objective, state: "active", rounds: 0, note: undefined })
    const running = active().has(id)
    markActive(id)
    void conversations
      .send(id, goalPrompt(objective), { delivery: running ? "steer" : undefined })
      .then(refreshPulse)
      .catch(fail)
  }
  function resumeGoal(id: string) {
    if (!goals[id]) return
    if (serviceGoals()) return serviceCommand(id, "resume")
    setGoals(id, { state: "active", note: undefined })
    if (!active().has(id)) void nextRound(id)
  }
  const pauseGoal = (id: string, note?: string) => {
    if (goals[id]?.state !== "active") return
    if (serviceGoals()) return serviceCommand(id, "pause")
    setGoals(id, { state: "paused", note })
  }
  const clearGoal = (id: string) => {
    if (serviceGoals() && goals[id] && goals[id].state !== "done") return serviceCommand(id, "clear")
    setGoals(
      produce((all) => {
        delete all[id]
      }),
    )
  }
  function goalCommand(id: string, command: NonNullable<ReturnType<typeof parseGoalCommand>>) {
    if (command.verb === "set") return setGoal(id, command.objective)
    if (!goals[id]) return say("This thread has no goal. Set one with /goal followed by what you want done")
    if (command.verb === "pause") return pauseGoal(id)
    if (command.verb === "resume") return resumeGoal(id)
    if (command.verb === "clear") return clearGoal(id)
    say(`Goal (${goals[id].state}, round ${goals[id].rounds + 1}): ${goals[id].objective}`)
  }

  // The thread as a document, for pasting somewhere else.
  function asMarkdown(id: string) {
    const lines = [`# ${threadTitle(id)}`, ""]
    for (const message of conversations.state[id]?.messages ?? []) {
      if (isUser(message)) lines.push("**You:**", "", message.text, "")
      if (!isAssistant(message)) continue
      for (const part of message.content) {
        if (part.type === "text" && part.text.trim()) lines.push(withoutMarkers(part.text), "")
        if (part.type === "tool")
          lines.push(`> ${part.name}: ${JSON.stringify(part.state.input ?? {}).slice(0, 160)}`, "")
      }
    }
    return lines.join("\n")
  }

  const act = (work: Promise<unknown>) => work.then(() => refreshSessions()).catch(fail)

  const actions = {
    seed,
    sides,
    sideAt,
    isSide,
    openSide,
    // The side chat's last answer, carried into the thread's composer.
    bringBack(parent: string) {
      const side = sides[parent]
      const messages = (side && conversations.state[side]?.messages) || []
      const reply = [...messages]
        .reverse()
        .find((message) => isAssistant(message) && message.content.some((part) => part.type === "text" && part.text.trim()))
      if (!reply || !isAssistant(reply)) return say("Nothing to bring back yet")
      const text = reply.content
        .map((part) => (part.type === "text" ? withoutMarkers(part.text) : ""))
        .join("\n")
        .trim()
      setSeed({ id: parent, text: `From a side chat:\n\n${text}\n\n`, append: true, at: Date.now() })
    },
    async closeSide(parent: string) {
      const side = sides[parent]
      setSides(produce((all) => void delete all[parent]))
      saveSides()
      if (side) await api().archive(side, true).catch(() => {})
      await refreshSessions()
    },
    seedComposer: (id: string, text: string, append = false) => setSeed({ id, text, append, at: Date.now() }),
    // Edit from here: the message and everything after it go, its text comes back to the
    // composer, and with `files` the agent's changes to disk since then are put back.
    async editFrom(id: string, messageID: string, text: string, files: boolean) {
      const here = session(id)
      if (files && here) {
        // Putting files back while another thread works in the same folder would pull
        // the floor out from under it.
        const sharing = sessions.list.some(
          (other) => other.id !== id && other.location.directory === here.location.directory && busy(other.id),
        )
        if (sharing) return say("Another thread is working in this folder. Let it finish before putting files back.")
      }
      try {
        if (busy(id)) {
          pauseGoal(id, "Stopped")
          await api().interrupt(id)
        }
        // A stop takes a moment to land; the service refuses to rewind a busy thread.
        for (let attempt = 0; ; attempt++) {
          try {
            await api().stageRewind(id, messageID, files)
            break
          } catch (error) {
            if (attempt >= 20 || !/busy/i.test(String(error instanceof Error ? error.message : error))) throw error
            await new Promise((done) => setTimeout(done, 250))
          }
        }
        await api().commitRewind(id)
        await conversations.load(id, { force: true })
        setSeed({ id, text, append: false, at: Date.now() })
        say(files ? "Rewound the conversation and its file changes" : "Rewound. Edit the message and send it again")
      } catch (error) {
        fail(error)
      }
    },
    marks,
    snoozedUntil,
    pin(id: string, on: boolean) {
      if (on) setMarks("pinned", id, Date.now())
      else setMarks("pinned", produce((pinned) => void delete pinned[id]))
      saveMarks()
    },
    snooze(id: string, until: number | undefined) {
      const title = threadTitle(id)
      if (until) setMarks("snoozed", id, until)
      else setMarks("snoozed", produce((snoozed) => void delete snoozed[id]))
      saveMarks()
      if (!until) return
      if (selected() === id) select(NEW)
      const when = new Date(until)
      const sameDay = when.toDateString() === new Date().toDateString()
      say(
        `Snoozed “${title}” until ${sameDay ? when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : when.toLocaleDateString([], { weekday: "long", hour: "numeric" })}`,
        {
          label: "Undo",
          run: () => {
            setMarks("snoozed", produce((snoozed) => void delete snoozed[id]))
            saveMarks()
          },
        },
      )
    },
    select,
    start,
    send,
    say,
    // Stopping a thread stops its goal too, or the next round would start at once.
    stop: (id: string) => {
      pauseGoal(id, "Stopped")
      void api().interrupt(id).then(refreshPulse).catch(fail)
    },
    setGoal,
    pauseGoal,
    resumeGoal,
    clearGoal,
    setThreadAccess: (id: string, value: Access) => act(api().setPermissions(id, rulesFor(value))),
    cancelHeld: (id: string, inboxID: string) => void conversations.cancelHeld(id, inboxID).catch(fail),
    deliverHeld: (id: string, inboxID: string, delivery: "steer" | "queue") =>
      void conversations.deliverHeld(id, inboxID, delivery).catch(fail),
    copyMarkdown: (id: string) =>
      void navigator.clipboard.writeText(asMarkdown(id)).then(() => say("Copied the thread as Markdown")),
    // What one turn changed on disk (folders under git only).
    turnChanges: (id: string, turnID: string) =>
      api()
        .diff(id, { from: turnID, to: turnID })
        .catch(() => []),
    archived: () =>
      api()
        .archivedSessions()
        .catch(() => [] as Session[]),
    async restore(id: string) {
      try {
        await api().archive(id, false)
        await refreshSessions()
        select(id)
      } catch (error) {
        fail(error)
      }
    },
    // Out of the list, not gone: the conversation is kept and can be brought back.
    async archive(id: string) {
      try {
        const title = threadTitle(id)
        await api().archive(id, true)
        if (selected() === id) select(NEW)
        setSessions("list", (list) => list.filter((item) => item.id !== id))
        say(`Archived “${title}”`, {
          label: "Undo",
          run: () => void api().archive(id, false).then(refreshSessions).catch(fail),
        })
      } catch (error) {
        fail(error)
      }
    },
    retry: (id: string) => void conversations.retry(id).catch(fail),
    rename: (id: string, title: string) => {
      setTitles(id, title)
      return act(api().rename(id, title))
    },
    setThreadRole: (id: string, agent: string) => act(api().setAgent(id, agent)),
    setThreadModel: (id: string, model: ModelRef) => {
      setPreferredModel(model)
      store("one.model", model)
      return act(api().setModel(id, model))
    },
    preferModel: (model: ModelRef) => {
      setPreferredModel(model)
      store("one.model", model)
    },
    // Give a thread a (different) folder to work in. This is how a conversation that
    // started as chat picks up a project.
    move: (id: string, directory: string) => act(api().move(id, directory)),
    compact: (id: string) => void api().compact(id).then(refreshPulse).catch(fail),
    async remove(id: string) {
      try {
        await api().remove(id)
        clearGoal(id)
        if (selected() === id) select(NEW)
        conversations.forget(id)
        setSessions("list", (list) => list.filter((item) => item.id !== id))
      } catch (error) {
        fail(error)
      }
    },
    // A copy of the thread, whole or up to a message, to take in another direction.
    async fork(id: string, before?: string) {
      try {
        const copy = await api().fork(id, before)
        setTitles(copy.id, threadTitle(id))
        await refreshSessions()
        select(copy.id)
      } catch (error) {
        fail(error)
      }
    },
    decide(id: string, requestID: string, decision: PermissionReply) {
      conversations.settle(id, "permissions", requestID)
      void api().decide(id, requestID, decision).then(refreshPulse).catch(fail)
    },
    answer(id: string, requestID: string, answers: string[][]) {
      conversations.settle(id, "questions", requestID)
      void api().answer(id, requestID, answers).then(refreshPulse).catch(fail)
    },
    dismiss(id: string, requestID: string) {
      conversations.settle(id, "questions", requestID)
      void api().dismiss(id, requestID).then(refreshPulse).catch(fail)
    },
    // A chat with nothing said yet, for work that starts somewhere other than the
    // composer (the image studio). Returns its folder.
    async newQuietThread(title: string) {
      try {
        const directory = await window.caimex.places.newTask(title)
        const created = await api().createSession({ directory, model: newModel(), title })
        setTitles(created.id, title)
        setSessions("list", (list) => [created, ...list.filter((item) => item.id !== created.id)])
        await conversations.load(created.id)
        select(created.id)
        return directory
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    refreshCatalog: () => void refreshCatalog(),
    catalogFailed,
    // Show one agent's latest conversation, or a fresh one if there is none yet.
    focusAgent(agent: string) {
      setAgentFocus(agent)
      store("one.agent", agent)
      setRole(agent)
      const latest = sessions.list
        .filter((item) => (item.agent ?? "build") === agent)
        .reduce<
          Session | undefined
        >((best, item) => (!best || item.time.updated > best.time.updated ? item : best), undefined)
      select(latest?.id ?? NEW)
    },
    // A new chat with one of the person's agents, ready to type into.
    talkTo(agent: string) {
      setTab("chat")
      setRole(agent)
      select(NEW)
    },
    async pickProject() {
      const directory = await window.caimex.pickFolder()
      if (directory) chooseProject(directory)
      return directory
    },
    chooseProject,
    setTab,
    // Device sign-in: the service asks the gateway for a code, the browser confirms it,
    // and the service stores the credential. Each run gets a token, so a cancelled or
    // restarted run stops polling instead of racing the new one.
    async signIn() {
      const run = ++signInRun
      const current = () => run === signInRun
      setSignInFlow({ stage: "starting" })
      try {
        const attempt = await api().startSignIn("device")
        if (!current()) return void api().cancelSignIn(attempt.attemptID).catch(() => {})
        setSignInFlow({ stage: "waiting", attempt, ...readDeviceCode(attempt.instructions) })
        void window.caimex.openExternal(attempt.url)
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 2000))
          if (!current()) return
          const status = await api().signInStatus(attempt.attemptID)
          if (!current()) return
          if (status.status === "pending") continue
          if (status.status === "complete") {
            setSignedIn(true)
            setSignInSkipped(false)
            store("one.signin.skipped", false)
            setSignInFlow({ stage: "done" })
            void refreshAccount()
            void refreshCatalog()
            setTimeout(() => current() && setSignInFlow(undefined), 1400)
            return
          }
          return void setSignInFlow({
            stage: "failed",
            message:
              status.status === "failed" ? status.message : "The code expired before it was confirmed. Try again.",
          })
        }
      } catch (error) {
        if (current())
          setSignInFlow({ stage: "failed", message: error instanceof Error ? error.message : String(error) })
      }
    },
    // Close the sign-in, cancelling an attempt that is still waiting.
    closeSignIn() {
      signInRun++
      const flow = signInFlow()
      if (flow?.stage === "waiting") void api().cancelSignIn(flow.attempt.attemptID).catch(() => {})
      setSignInFlow(undefined)
    },
    reopenSignIn() {
      const flow = signInFlow()
      if (flow?.stage === "waiting") void window.caimex.openExternal(flow.attempt.url)
    },
    skipSignIn() {
      setSignInSkipped(true)
      store("one.signin.skipped", true)
    },
    signOut() {
      const ids = account()?.ids ?? []
      if (!ids.length) return say("This sign-in comes from an environment variable; remove it to sign out.")
      setConfirming({
        title: "Sign out of Caimex?",
        body: local(
          "Caimex models, web search and voice stop until you sign in again. This also signs out the caimex command line. Your chats and files stay on this Mac.",
        ),
        action: "Sign out",
        danger: true,
        run: () =>
          void Promise.all(ids.map((id) => api().signOut(id)))
            .then(() => {
              setAccount(undefined)
              setSignedIn(false)
              setSignInSkipped(false)
              store("one.signin.skipped", false)
              void refreshCatalog()
              say("Signed out")
            })
            .catch(fail),
      })
    },
    refreshSessions,
    refreshPulse,
    reconnect,
  }

  // ---- live ----------------------------------------------------------------------
  function handle(event: DaemonEvent) {
    conversations.apply(event)
    dispatchVoiceEvent(event)
    const id = eventSession(event)
    // The goal plugin publishes each change; the payload's shape is the plugin's, so it is
    // only a hint to read the goal again.
    if (id && serviceGoals() && /goal/i.test(event.type)) void refreshGoal(id)
    if (id && isRequestEvent(event.type)) asked.add(id)
    // A rewind removes messages, which the event reducer can't express; reload instead.
    if (event.type === "session.revert.committed" && id && conversations.state[id])
      void conversations.load(id, { force: true })
    if (event.type === "session.created" || event.type === "session.deleted" || event.type === "session.updated") {
      if (event.type === "session.deleted" && id) {
        conversations.forget(id)
        if (selected() === id) select(NEW)
      }
      return refreshSessionsSoon()
    }
    // Cost arrives as it is spent; the list would otherwise only catch up at the end.
    if (id && event.type === "session.usage.updated" && typeof event.data.cost === "number")
      setSessions("list", (item) => item.id === id, "cost", event.data.cost)
    if (id && event.type === "session.step.started") markActive(id)
    if (RUN_EDGES.has(event.type) || isRequestEvent(event.type)) refreshPulse()
    if (id && !session(id) && event.type.startsWith("session.")) refreshSessionsSoon()
  }

  function loadEverything() {
    // Ask once which way goals run here (see `serviceGoals`).
    void api()
      .goal("ses_probe")
      .then((goal) => setServiceGoals(goal !== undefined))
      .catch(() => setServiceGoals(false))
    void refreshSessions()
    void refreshCatalog()
    void refreshAccount()
    refreshPulse()
    const id = selected()
    if (id !== NEW) void conversations.load(id, { force: true })
  }

  createEffect(on(api, loadEverything))

  onMount(() => {
    const abort = new AbortController()
    let failures = 0
    // The event stream is the app's heartbeat: when it drops, reconnect and reload
    // whatever may have been missed while it was down.
    void (async () => {
      while (!abort.signal.aborted) {
        try {
          const info = await api().health()
          setVersion(info.version)
          setOnline(true)
          if (failures > 0) loadEverything()
          failures = 0
          for await (const event of api().events(abort.signal)) handle(event)
        } catch {
          if (abort.signal.aborted) return
        }
        failures++
        setOnline(false)
        // The daemon may have come back on another port; ask the main process again.
        if (failures % 3 === 0) reconnect()
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * failures, 5000)))
      }
    })()

    const poll = setInterval(refreshPulse, 5000)
    const ticker = setInterval(() => setMinute(Date.now()), 60_000)
    const list = setInterval(() => void refreshSessions(), 45_000)
    const onFocus = () => {
      void refreshSessions()
      void refreshAccount()
      const id = selected()
      if (unread().has(id)) setUnread(new Set([...unread()].filter((item) => item !== id)))
    }
    window.addEventListener("focus", onFocus)
    const offOpen = window.caimex.onOpenThread((id) => select(id))
    onCleanup(() => {
      abort.abort()
      clearInterval(poll)
      clearInterval(ticker)
      clearInterval(list)
      window.removeEventListener("focus", onFocus)
      offOpen()
    })
  })

  // The remembered thread may be gone (deleted from the CLI, say).
  createEffect(() => {
    if (sessions.loaded && selected() !== NEW && !session(selected())) setSelected(NEW)
  })

  return {
    api,
    conversations,
    suggest: commands.suggest,
    places,
    sessions,
    catalog,
    signedIn,
    account,
    signInFlow,
    signInSkipped,
    online,
    version,
    active,
    waiting,
    unread,
    selected,
    current,
    conversation,
    context,
    notice,
    dismissNotice: () => setNotice(undefined),
    confirming,
    confirm: setConfirming,
    goals,
    serviceGoals,
    ownAgents,
    access,
    setAccess,
    accessOf: (id: string) => accessOf(session(id)),
    starting,
    role,
    setRole,
    tab,
    agentFocus,
    project,
    newModel,
    recentFolders,
    busy,
    kind,
    modelOf,
    threadTitle,
    folderLabel: (directory: string) => folderName(directory),
    ...actions,
  }
}
