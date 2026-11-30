import { createEffect, createMemo, createResource, createSignal, For, Match, on, onCleanup, Show, Switch } from "solid-js"
import { automationThread, type AutomationInfo, type AutomationRequest, type Session } from "../api"
import { isOwnAgent } from "../avatars"
import { ago, folderName, tidyPath } from "../format"
import { Icon } from "../icons"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { Avatar } from "./agents-page"
import { Placeholder } from "./list-state"
import type { IconName } from "../icons"

// Library → Automations (OpenCode 2.4 / Caimex 2.4.1).
// Runs on the service's automation engine (`experimental.automations`):
// - Triggers: scheduled (once, every, daily, weekdays, weekly, cron) OR reactive MCP events.
// - Actions: Prompt (into an ongoing thread or subagent), Shell command, or Code Mode JS
//   script with access to connected MCP tools and persisted state across runs.

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

// Added to prompt automations so a run that finds something notifies you.
const NOTIFY =
  "\n\nThis runs on a schedule while I may be away. If something needs my attention, send me a notification with the notify tool; if nothing does, don't."
const shown = (prompt: string) => prompt.replace(NOTIFY, "")

type Kind = "once" | "every" | "daily" | "weekdays" | "weekly" | "cron"
type ActionKind = "prompt" | "shell" | "code"
type ApprovalMode = "hold" | "deny"

type Draft = {
  name: string
  actionKind: ActionKind
  prompt: string
  command: string
  code: string
  codeArgs: string
  role: string
  kind: Kind
  time: string
  day: number
  every: number
  unit: "minutes" | "hours" | "days"
  at: string
  cron: string
  approvalMode: ApprovalMode
  maxCostUsd: string
  timeoutMinutes: string
}

const STARTERS: { label: string; about: string; badge: string; draft: Partial<Draft> }[] = [
  {
    label: "Morning brief",
    about: "Weekdays at 8: what needs you today",
    badge: "Prompt",
    draft: {
      name: "Morning brief",
      actionKind: "prompt",
      kind: "weekdays",
      time: "08:00",
      role: "research",
      prompt:
        "Good morning. Using the connections you have (email, calendar, chat, documents) and the web where useful, give me a short brief for today: what needs a reply or a decision today, what is coming up this week, and anything that looks wrong, such as a clash, a missed reply or a deadline. Lead with what matters most. If nothing needs me, say so in one line.",
    },
  },
  {
    label: "Keep an eye on something",
    about: "Every 3 hours, speaks only when it matters",
    badge: "Prompt",
    draft: {
      name: "Keep an eye on",
      actionKind: "prompt",
      kind: "every",
      every: 3,
      unit: "hours",
      role: "research",
      prompt:
        "Check [what to watch, e.g. replies from the bank, the status page of our gateway, news about our competitors]. Compare with what you found last time in this thread. If something changed that I should know about, tell me what and why it matters. If nothing did, reply only: Nothing new.",
    },
  },
  {
    label: "Shell health check",
    about: "Run a local shell command on a schedule",
    badge: "Shell",
    draft: {
      name: "Shell health check",
      actionKind: "shell",
      kind: "every",
      every: 1,
      unit: "hours",
      command: "echo \"Checked at $(date)\"",
    },
  },
  {
    label: "MCP Code Mode watcher",
    about: "Zero-token JS script calling MCP tools, waking AI only on change",
    badge: "Code",
    draft: {
      name: "MCP Code Mode watcher",
      actionKind: "code",
      kind: "every",
      every: 15,
      unit: "minutes",
      code: [
        "// Receives input = { state, now, runs, args } and connected MCP tools via tools.<server>.<tool>(...)",
        "// Return { state, send?: { prompt }, done?: boolean }. Omit `send` to stay silent at zero token cost.",
        "const prev = state?.lastChecked ?? 0",
        "return { state: { lastChecked: now } }",
      ].join("\n"),
    },
  },
]

// Ways to start, as sentences: one fills the box above, ready to change and send.
const EXAMPLES: { text: string; icon: IconName }[] = [
  { text: "Every weekday at 8, brief me on what needs me today", icon: "clock" },
  { text: "Every 3 hours, check our status page and tell me only if something changed", icon: "search" },
  { text: "Every Friday at 4, summarise what I worked on this week", icon: "pen" },
  { text: "Every hour, run `df -h` and tell me if any disk is over 90% full", icon: "wrench" },
]

type Group = AutomationInfo["status"]
const GROUP_LABEL: Record<Group, string> = { active: "Active", paused: "Paused", done: "Ended" }

// A short "when next" for a row: "in 5 min", "in 3 h", "tomorrow", "Mon".
function soon(ms: number) {
  const minutes = Math.round((ms - Date.now()) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.round(minutes / 60)
  const date = new Date(ms)
  if (hours < 12 || date.toDateString() === new Date().toDateString()) return `in ${hours} h`
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  if (date.toDateString() === tomorrow.toDateString()) return "tomorrow"
  return date.toLocaleDateString(undefined, { weekday: "short" })
}

const blank = (): Draft => ({
  name: "",
  actionKind: "prompt",
  prompt: "",
  command: "",
  code: "",
  codeArgs: "",
  role: "",
  kind: "daily",
  time: "08:00",
  day: 1,
  every: 1,
  unit: "hours",
  at: "",
  cron: "0 8 * * 1-5",
  approvalMode: "hold",
  maxCostUsd: "",
  timeoutMinutes: "",
})

function triggerOf(draft: Draft): AutomationRequest["trigger"] {
  const [hour, minute] = draft.time.split(":").map((part) => Number(part) || 0)
  const tz = ZONE
  switch (draft.kind) {
    case "once":
      return { type: "at", at: draft.at, tz }
    case "every":
      return { type: "every", every: `${Math.max(1, draft.every)} ${draft.unit}`, tz }
    case "daily":
      return { type: "cron", cron: `${minute} ${hour} * * *`, tz }
    case "weekdays":
      return { type: "cron", cron: `${minute} ${hour} * * 1-5`, tz }
    case "weekly":
      return { type: "cron", cron: `${minute} ${hour} * * ${draft.day}`, tz }
    case "cron":
      return { type: "cron", cron: draft.cron.trim(), tz }
  }
}

const pad = (value: string) => value.padStart(2, "0")
const clock = (hour: string, minute: string) => `${pad(hour)}:${pad(minute)}`

export function describeTrigger(trigger: AutomationInfo["trigger"]) {
  if (trigger.type === "event") return `On ${trigger.server} · ${trigger.event}`
  if (trigger.type === "every") {
    const [count, unit] = trigger.every.split(" ")
    return count === "1" ? `Every ${unit.replace(/s$/, "")}` : `Every ${trigger.every}`
  }
  if (trigger.type === "at") {
    const parsed = new Date(trigger.at)
    if (!Number.isFinite(parsed.getTime())) return `Once, ${trigger.at}`
    return `Once, ${parsed.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
  }
  const match = /^(\d+) (\d+) \* \* (\*|1-5|[0-6])$/.exec(trigger.cron.trim())
  if (!match) return `Cron ${trigger.cron}`
  const [, minute, hour, days] = match
  const at = clock(hour, minute)
  if (days === "*") return `Every day at ${at}`
  if (days === "1-5") return `Weekdays at ${at}`
  return `${DAYS[Number(days)]}s at ${at}`
}

function upcoming(ms: number) {
  const date = new Date(ms)
  const today = new Date()
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
  if (date.toDateString() === today.toDateString()) return `today at ${time}`
  if (date.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`
  return date.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}

const OUTCOMES: Record<NonNullable<AutomationInfo["lastOutcome"]>, string> = {
  fired: "ran",
  late: "ran late (the Mac was asleep or busy)",
  expired: "ended",
  skipped: "skipped",
  disabled: "skipped: automations were off",
  failed: "failed",
}

// Who runs a prompt automation: the agent of the thread it prompts. Shell and Code Mode
// automations run without a model, so nobody does.
export function automationAgent(job: AutomationInfo, sessions: Session[]) {
  if (job.action.type !== "prompt") return undefined
  if (job.action.to && "subagent" in job.action.to) return job.action.to.subagent
  const thread = automationThread(job)
  return sessions.find((session) => session.id === thread)?.agent ?? "build"
}

function summaryOf(job: AutomationInfo) {
  if (job.action.type === "prompt") return shown(job.action.prompt)
  if (job.action.type === "shell") return job.action.command
  return job.action.code
}


// The service's refusals, said as what to do about them.
function explain(message: string) {
  if (/permission denied: shell/i.test(message))
    return "The service won't run this command unattended. Commands with pipes (|), redirects or chained steps are refused; try a single command, or describe it in words above and let an agent set it up."
  if (/needs approval, and nobody is present/i.test(message))
    return "This would need your OK every time it runs, and nobody is there to give it. Describe it in words above instead: an agent sets it up with the access it needs."
  if (/permission denied/i.test(message))
    return "The service refused this automation: the agent running it isn't allowed to do that unattended."
  return message
}

export function Scheduled(props: {
  ws: Workspace
  onOpen: (sessionID: string) => void
  onClose?: () => void
  // Opened from an agent's profile: start a new automation that this agent runs.
  agent?: { id: string; at: number }
}) {
  const ws = props.ws
  const api = () => ws.api()
  const [enabled, { refetch: recheck }] = createResource(() => window.caimex.schedules.enabled())
  const [jobs, { refetch }] = createResource(
    () => enabled() === true,
    async (on) => (on ? api().automations() : []),
  )
  {
    const again = () => void refetch()
    const timer = setInterval(again, 30_000)
    window.addEventListener("focus", again)
    onCleanup(() => {
      clearInterval(timer)
      window.removeEventListener("focus", again)
    })
  }
  const [draft, setDraft] = createSignal<Draft>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [ran, setRan] = createSignal<string>()

  const roles = createMemo(() => pickableRoles(ws.catalog().agents))
  const specialists = createMemo(() => roles().filter((agent) => !isOwnAgent(agent.id)))
  const yours = createMemo(() => roles().filter((agent) => isOwnAgent(agent.id)))
  // While set, every new draft (a template included) is run by this agent.
  const [pinned, setPinned] = createSignal<string>()
  const titleOf = (job: AutomationInfo) =>
    job.name || (automationThread(job) ? ws.threadTitle(automationThread(job)!) : undefined) || "Automation"

  const all = createMemo(() =>
    [...(jobs.error ? [] : (jobs.latest ?? []))].sort(
      (a, b) =>
        (a.status === "done" ? 1 : 0) - (b.status === "done" ? 1 : 0) ||
        (a.nextDueAt ?? Infinity) - (b.nextDueAt ?? Infinity),
    ),
  )


  async function enable() {
    setBusy(true)
    setError(undefined)
    try {
      await window.caimex.schedules.enable()
      await recheck()
      for (let attempt = 0; attempt < 10; attempt++) {
        if (await api().automations().then(() => true, () => false)) break
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      await refetch()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const start = (preset?: Partial<Draft>) => {
    setError(undefined)
    const roleIDs = roles().map((agent) => agent.id)
    const next = { ...blank(), ...preset }
    if (pinned() && roleIDs.includes(pinned()!)) next.role = pinned()!
    if (!roleIDs.includes(next.role)) next.role = roleIDs.includes("research") ? "research" : (roleIDs[0] ?? "")
    setDraft(next)
  }
  createEffect(
    on(
      () => props.agent?.at,
      () => {
        if (!props.agent) return
        setPinned(props.agent.id)
        // Templates are the quickest start; the form is one click away.
        setDraft(undefined)
      },
    ),
  )
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => current && { ...current, [key]: value })

  const jobMeta = (job: AutomationInfo) => {
    const thread = automationThread(job)
    if (!thread) return undefined
    const session = ws.sessions.list.find((item) => item.id === thread)
    return (
      session?.metadata as { caimexJob?: { approvalMode?: ApprovalMode; maxCostUsd?: number; timeoutMs?: number } } | undefined
    )?.caimexJob
  }

  const problem = () => {
    const current = draft()
    if (!current) return
    if (!current.name.trim()) return "Give the automation a name."
    if (current.actionKind === "prompt" && !current.prompt.trim()) return "Say what it should do."
    if (current.actionKind === "shell" && !current.command.trim()) return "Enter a shell command to run."
    if (current.actionKind === "code" && !current.code.trim()) return "Enter a Code Mode JavaScript script."
    if (current.actionKind === "code" && current.codeArgs.trim()) {
      try {
        JSON.parse(current.codeArgs)
      } catch {
        return "Script args must be valid JSON."
      }
    }
    if (current.kind === "once" && !current.at) return "Pick when it should run."
    if (current.kind === "cron" && current.cron.trim().split(/\s+/).length !== 5) return "A cron schedule has five parts."
    if (current.actionKind === "prompt" && current.maxCostUsd.trim()) {
      const cost = Number(current.maxCostUsd)
      if (!Number.isFinite(cost) || cost <= 0) return "Max spend must be a positive dollar amount."
    }
    if (current.actionKind === "prompt" && current.timeoutMinutes.trim()) {
      const minutes = Number(current.timeoutMinutes)
      if (!Number.isFinite(minutes) || minutes <= 0) return "Max run time must be a positive number of minutes."
    }
  }

  async function save() {
    const current = draft()
    if (!current || problem()) return
    setBusy(true)
    setError(undefined)
    try {
      const cost = current.maxCostUsd.trim() ? Number(current.maxCostUsd) : undefined
      const maxCostUsd = cost && Number.isFinite(cost) && cost > 0 ? cost : undefined
      const minutes = current.timeoutMinutes.trim() ? Number(current.timeoutMinutes) : undefined
      const timeoutMs = minutes && Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60_000) : undefined
      const directory = await window.caimex.places.newTask(current.name)
      const pinnedModel = ws.ownAgents().find((agent) => agent.id === current.role)?.model
      const session = await api().createSession({
        directory,
        // An agent with its own model keeps it; the service picks it when none is sent.
        model: pinnedModel ? undefined : ws.newModel(),
        agent: current.role || undefined,
        title: current.name.trim(),
        metadata: {
          caimexJob: {
            unattended: true,
            approvalMode: current.approvalMode,
            name: current.name.trim(),
            ...(maxCostUsd ? { maxCostUsd } : {}),
            ...(timeoutMs ? { timeoutMs } : {}),
          },
        },
      })

      const action: AutomationRequest["action"] =
        current.actionKind === "shell"
          ? { type: "shell", command: current.command.trim(), cwd: directory }
          : current.actionKind === "code"
            ? {
                type: "code",
                code: current.code.trim(),
                ...(current.codeArgs.trim() ? { args: JSON.parse(current.codeArgs) } : {}),
              }
            : { type: "prompt", prompt: current.prompt.trim() + NOTIFY }

      await api().createAutomation({
        sessionID: session.id,
        name: current.name.trim(),
        trigger: triggerOf(current),
        action,
      })
      setDraft(undefined)
      await refetch()
    } catch (cause) {
      setError(explain(cause instanceof Error ? cause.message : String(cause)))
    } finally {
      setBusy(false)
    }
  }

  async function watchMcpEvent() {
    setBusy(true)
    setError(undefined)
    try {
      const directory = await window.caimex.places.newTask("MCP Event Automation")
      const session = await api().createSession({
        directory,
        model: ws.newModel(),
        title: "Create MCP event automation",
      })
      await api().prompt(
        session.id,
        "I want to create a reactive automation that listens to an MCP server event (using the automation tool). Check which MCP servers are connected and advertise events, then ask me which event and action (prompt, shell command, or Code Mode script) I want to set up.",
      )
      props.onOpen(session.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  // ---- the list and the one picked ------------------------------------------------
  const [query, setQuery] = createSignal("")
  const [showDone, setShowDone] = createSignal(false)
  const [picked, setPicked] = createSignal<string>()
  const [asked, setAsked] = createSignal("")
  let askField: HTMLInputElement | undefined

  const agentOf = (job: AutomationInfo) => automationAgent(job, ws.sessions.list)
  const subline = (job: AutomationInfo) => {
    const who = agentOf(job)
    const doer = who ? roleLabel(who) : job.action.type === "shell" ? "Shell command" : "Code Mode script"
    return `${describeTrigger(job.trigger)} · ${doer} · ${folderName(job.directory)}`
  }
  // The one thing worth seeing at a glance, OpenCode-style: trouble, listening, or when next.
  const badge = (job: AutomationInfo): { tone: "danger" | "live" | "muted"; text: string } | undefined => {
    if (job.lastOutcome === "failed") return { tone: "danger", text: "Failed" }
    if (job.status === "done") return job.lastOutcome === "expired" ? { tone: "muted", text: "Ended" } : undefined
    if (job.status === "paused") return { tone: "muted", text: "Paused" }
    if (job.trigger.type === "event") return { tone: "live", text: "Live" }
    if (job.nextDueAt) return { tone: "muted", text: soon(job.nextDueAt) }
  }
  const filtered = createMemo(() => {
    const words = query().trim().toLowerCase()
    if (!words) return all()
    return all().filter((job) => `${titleOf(job)} ${subline(job)} ${summaryOf(job)}`.toLowerCase().includes(words))
  })
  const groups = createMemo(() =>
    (["active", "paused", "done"] as Group[])
      .map((status) => ({ status, items: filtered().filter((job) => job.status === status) }))
      .filter((group) => group.items.length),
  )
  // The picked one, or the first shown; stays put when pausing reorders the list.
  const selected = createMemo(() => all().find((job) => job.id === picked()) ?? groups()[0]?.items[0])

  // A new automation in words: a chat, run by the pinned agent if there is one, whose
  // first message asks for it to be set up with the service's automation tools.
  async function describe(text: string) {
    const request = text.trim()
    if (!request || busy()) return
    setBusy(true)
    setError(undefined)
    try {
      ws.setTab("chat")
      if (pinned()) ws.setRole(pinned()!)
      await ws.start(
        `${request}\n\n(Set this up as an automation with the automation tools, then reply in one line with what you set up and when it first runs.)`,
        [],
      )
      setAsked("")
      const created = ws.selected()
      if (created) props.onOpen(created)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  function confirmDelete(job: AutomationInfo) {
    ws.confirm({
      title: `Delete "${titleOf(job)}"?`,
      body: "It stops running. Its thread and anything it made stay where they are.",
      action: "Delete",
      danger: true,
      run: () => void act(job, "remove"),
    })
  }

  // What one automation does, when, and what happened last time.
  const Inspector = (view: { job: AutomationInfo }) => {
    const job = () => view.job
    const thread = () => automationThread(job())
    const meta = () => jobMeta(job())
    const code = () => job().action.type !== "prompt"
    const outcome = () => {
      const text = OUTCOMES[job().lastOutcome ?? "fired"]
      return text[0].toUpperCase() + text.slice(1)
    }
    const doing = () => {
      const action = job().action
      if (action.type === "shell") return "Runs a shell command, without a model."
      if (action.type === "code")
        return "Runs a Code Mode script with your connected tools; a model is woken only when it asks."
      const who = agentOf(job())
      return who ? `${roleLabel(who)} gets this message in its thread:` : "Sends this message to its thread:"
    }
    return (
      <article class="auto-inspector">
        <header class="auto-inspector-head" data-layout="stacked">
          <div class="auto-inspector-title">
            <Show when={agentOf(job())}>{(who) => <Avatar id={who()} size={28} />}</Show>
            <div>
              <h3>{titleOf(job())}</h3>
              <p>
                {GROUP_LABEL[job().status]}
                <Show when={job().status === "active" && job().trigger.type !== "event" && job().nextDueAt}>
                  {(at) => <> · next run {upcoming(at())}</>}
                </Show>
                <Show when={job().status === "active" && job().trigger.type === "event"}> · listening</Show>
              </p>
            </div>
          </div>
          <div class="auto-inspector-actions">
            <Show when={job().status !== "done" && job().action.type === "prompt" && thread()}>
              <button class="button quiet" title="Run it now, outside its schedule" onClick={() => void act(job(), "run")}>
                {ran() === job().id ? "Started" : "Run now"}
              </button>
            </Show>
            <Show when={job().status !== "done"}>
              <button
                class="button quiet"
                onClick={() => void act(job(), job().status === "paused" ? "resume" : "pause")}
              >
                {job().status === "paused" ? "Resume" : "Pause"}
              </button>
            </Show>
            <Show when={thread()}>
              {(id) => (
                <button class="button quiet" onClick={() => props.onOpen(id())}>
                  Open thread
                </button>
              )}
            </Show>
            <span class="spacer" />
            <button class="button quiet auto-delete" onClick={() => confirmDelete(job())}>
              Delete
            </button>
          </div>
        </header>

        <dl class="auto-facts">
          <dt>When</dt>
          <dd>
            <span>{describeTrigger(job().trigger)}</span>
            <span class="auto-muted">{job().tz}</span>
          </dd>

          <dt>Does</dt>
          <dd>
            <span>{doing()}</span>
            <pre class="auto-body" classList={{ mono: code() }}>
              {summaryOf(job())}
            </pre>
          </dd>

          <Show when={meta()}>
            {(limits) => (
              <>
                <dt>Limits</dt>
                <dd>
                  <span>
                    {limits().approvalMode === "hold" ? "Waits for your OK on anything risky" : "Refuses anything risky"}
                    {limits().maxCostUsd ? ` · up to $${limits().maxCostUsd!.toFixed(2)} a run` : ""}
                    {limits().timeoutMs
                      ? ` · stops after ${Math.max(1, Math.round(limits().timeoutMs! / 60_000))} min`
                      : ""}
                  </span>
                </dd>
              </>
            )}
          </Show>

          <dt>Last run</dt>
          <dd>
            <Show when={job().lastRunAt} fallback={<span class="auto-muted">Not run yet</span>}>
              {(at) => (
                <span classList={{ "schedule-failed": job().lastOutcome === "failed" }}>
                  {outcome()} {ago(at())}
                  <span class="auto-muted">
                    {" "}
                    · {job().runCount} {job().runCount === 1 ? "run" : "runs"} in all
                  </span>
                </span>
              )}
            </Show>
            <Show when={job().lastOutput}>
              <pre class="auto-body mono">{job().lastOutput}</pre>
            </Show>
          </dd>

          <Show when={job().state !== undefined}>
            <dt>Remembers</dt>
            <dd>
              <pre class="auto-body mono">{JSON.stringify(job().state, null, 2)}</pre>
            </dd>
          </Show>
        </dl>

        <dl class="auto-facts auto-facts-small">
          <dt>Folder</dt>
          <dd class="mono">{tidyPath(job().directory, ws.places()?.home)}</dd>
          <dt>Created</dt>
          <dd>{ago(job().time.created)}</dd>
        </dl>
      </article>
    )
  }

  async function act(job: AutomationInfo, action: "pause" | "resume" | "remove" | "run") {
    setError(undefined)
    try {
      if (action === "pause") await api().pauseAutomation(job.id)
      if (action === "resume") await api().resumeAutomation(job.id)
      if (action === "remove") await api().removeAutomation(job.id)
      const thread = automationThread(job)
      if (action === "run" && thread && job.action.type === "prompt") {
        await api().prompt(thread, job.action.prompt, [], "steer")
        setRan(job.id)
        setTimeout(() => setRan((id) => (id === job.id ? undefined : id)), 4000)
      }
      await refetch()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  return (
    <div class="scheduled">
      <Switch>
        <Match when={enabled() === false}>
          <section class="lib-group">
            <h3>Automations</h3>
            <p class="lib-hint">
              Run prompts, shell commands, or zero-token Code Mode scripts on a schedule—or react automatically to MCP
              server events. Automations keep running with this window closed while the Mac is awake.
            </p>
            <button class="button primary" disabled={busy()} onClick={() => void enable()}>
              {busy() ? "Turning on…" : "Turn on automations"}
            </button>
          </section>
        </Match>
        <Match when={draft()}>
          {(current) => (
            <section class="lib-group schedule-form">
              <h3>{current().name.trim() || "New automation"}</h3>
              <div class="form-row auto-presets">
                <span>Start from</span>
                <div class="auto-preset-list">
                  <For each={STARTERS}>
                    {(starter) => (
                      <button type="button" class="chip quiet" title={starter.about} onClick={() => start(starter.draft)}>
                        {starter.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>
              <label class="form-row">
                <span>Name</span>
                <input
                  class="field"
                  value={current().name}
                  placeholder="Morning brief, Health check, MCP watcher…"
                  onInput={(event) => set("name", event.currentTarget.value)}
                />
              </label>

              <div class="form-row">
                <span>Action type</span>
                <div class="filters" role="radiogroup" aria-label="Action type">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={current().actionKind === "prompt"}
                    aria-selected={current().actionKind === "prompt"}
                    onClick={() => set("actionKind", "prompt")}
                  >
                    Prompt
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={current().actionKind === "shell"}
                    aria-selected={current().actionKind === "shell"}
                    onClick={() => set("actionKind", "shell")}
                  >
                    Shell command
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={current().actionKind === "code"}
                    aria-selected={current().actionKind === "code"}
                    onClick={() => set("actionKind", "code")}
                  >
                    Code Mode script
                  </button>
                </div>
              </div>

              <Switch>
                <Match when={current().actionKind === "prompt"}>
                  <label class="form-row tall">
                    <span>What it should do each time</span>
                    <textarea
                      class="field"
                      value={current().prompt}
                      placeholder="Write it as you would ask in a chat. Say what to do when there is nothing to report."
                      onInput={(event) => set("prompt", event.currentTarget.value)}
                    />
                  </label>
                </Match>
                <Match when={current().actionKind === "shell"}>
                  <label class="form-row tall">
                    <span>Shell command</span>
                    <textarea
                      class="field mono-field"
                      value={current().command}
                      placeholder="e.g. curl -sf https://api.caimex.ai/health || echo 'down'"
                      onInput={(event) => set("command", event.currentTarget.value)}
                    />
                  </label>
                </Match>
                <Match when={current().actionKind === "code"}>
                  <label class="form-row tall">
                    <span>Code Mode JavaScript (zero model tokens; access MCP via tools.*)</span>
                    <textarea
                      class="field mono-field"
                      value={current().code}
                      placeholder={"// input = { state, now, runs, args }\nreturn { state: { checked: now } }"}
                      onInput={(event) => set("code", event.currentTarget.value)}
                    />
                  </label>
                  <label class="form-row">
                    <span>Static args JSON (optional)</span>
                    <input
                      class="field mono-field"
                      value={current().codeArgs}
                      placeholder='{"threshold": 5}'
                      onInput={(event) => set("codeArgs", event.currentTarget.value)}
                    />
                  </label>
                </Match>
              </Switch>

              <div class="schedule-when">
                <label class="form-row">
                  <span>When</span>
                  <select class="field" value={current().kind} onChange={(event) => set("kind", event.currentTarget.value as Kind)}>
                    <option value="daily">Every day</option>
                    <option value="weekdays">Weekdays</option>
                    <option value="weekly">Once a week</option>
                    <option value="every">Repeating</option>
                    <option value="once">Once</option>
                    <option value="cron">Custom (cron)</option>
                  </select>
                </label>
                <Switch>
                  <Match when={current().kind === "daily" || current().kind === "weekdays"}>
                    <label class="form-row">
                      <span>At</span>
                      <input class="field" type="time" value={current().time} onInput={(event) => set("time", event.currentTarget.value)} />
                    </label>
                  </Match>
                  <Match when={current().kind === "weekly"}>
                    <label class="form-row">
                      <span>On</span>
                      <select class="field" value={current().day} onChange={(event) => set("day", Number(event.currentTarget.value))}>
                        <For each={DAYS}>{(day, index) => <option value={index()}>{day}</option>}</For>
                      </select>
                    </label>
                    <label class="form-row">
                      <span>At</span>
                      <input class="field" type="time" value={current().time} onInput={(event) => set("time", event.currentTarget.value)} />
                    </label>
                  </Match>
                  <Match when={current().kind === "every"}>
                    <label class="form-row">
                      <span>Every</span>
                      <input
                        class="field"
                        type="number"
                        min="1"
                        max="999"
                        value={current().every}
                        onInput={(event) => set("every", Number(event.currentTarget.value))}
                      />
                    </label>
                    <label class="form-row">
                      <span>Unit</span>
                      <select
                        class="field"
                        value={current().unit}
                        onChange={(event) => set("unit", event.currentTarget.value as Draft["unit"])}
                      >
                        <option value="minutes">Minutes</option>
                        <option value="hours">Hours</option>
                        <option value="days">Days</option>
                      </select>
                    </label>
                  </Match>
                  <Match when={current().kind === "once"}>
                    <label class="form-row">
                      <span>Date and time</span>
                      <input
                        class="field"
                        type="datetime-local"
                        value={current().at}
                        onInput={(event) => set("at", event.currentTarget.value)}
                      />
                    </label>
                  </Match>
                  <Match when={current().kind === "cron"}>
                    <label class="form-row">
                      <span>Cron (min hour day month weekday)</span>
                      <input
                        class="field"
                        value={current().cron}
                        placeholder="0 8 * * 1-5"
                        onInput={(event) => set("cron", event.currentTarget.value)}
                      />
                    </label>
                  </Match>
                </Switch>
                <Show when={current().actionKind === "prompt"}>
                  <label class="form-row">
                    <span>Who does it</span>
                    <select class="field" value={current().role} onChange={(event) => set("role", event.currentTarget.value)}>
                      <optgroup label="Specialists">
                        <For each={specialists()}>{(agent) => <option value={agent.id}>{roleLabel(agent.id)}</option>}</For>
                      </optgroup>
                      <Show when={yours().length}>
                        <optgroup label="Your agents">
                          <For each={yours()}>{(agent) => <option value={agent.id}>{roleLabel(agent.id)}</option>}</For>
                        </optgroup>
                      </Show>
                    </select>
                  </label>
                </Show>
              </div>

              <Show when={current().actionKind === "prompt"}>
                <div class="form-row">
                  <span>When approval is needed</span>
                  <div class="filters" role="radiogroup" aria-label="When approval is needed">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={current().approvalMode === "hold"}
                      aria-selected={current().approvalMode === "hold"}
                      onClick={() => set("approvalMode", "hold")}
                    >
                      Hold for my approval
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={current().approvalMode === "deny"}
                      aria-selected={current().approvalMode === "deny"}
                      onClick={() => set("approvalMode", "deny")}
                    >
                      Refuse automatically
                    </button>
                  </div>
                </div>
                <div class="schedule-when">
                  <label class="form-row">
                    <span>Max spend per run (USD, optional)</span>
                    <input
                      class="field"
                      type="number"
                      min="0.01"
                      step="0.25"
                      placeholder="e.g. 1.00"
                      value={current().maxCostUsd}
                      onInput={(event) => set("maxCostUsd", event.currentTarget.value)}
                    />
                  </label>
                  <label class="form-row">
                    <span>Max run time (minutes, optional)</span>
                    <input
                      class="field"
                      type="number"
                      min="1"
                      step="1"
                      placeholder="e.g. 15"
                      value={current().timeoutMinutes}
                      onInput={(event) => set("timeoutMinutes", event.currentTarget.value)}
                    />
                  </label>
                </div>
              </Show>

              <Show when={current().actionKind === "prompt" && current().role}>
                <p class="lib-hint schedule-who-hint">
                  <Avatar id={current().role} size={18} />
                  <span>
                    {roleLabel(current().role)} runs it with its own personality, skills, connectors and access. Each run is
                    a new message in one thread, listed under {roleLabel(current().role)} in Agents.
                  </span>
                </p>
              </Show>
              <p class="lib-hint">
                Times are {ZONE}.{" "}
                <Switch>
                  <Match when={current().actionKind === "code"}>
                    Code Mode runs confined JavaScript with no model call and returns optional state or a prompt to wake its thread.
                  </Match>
                  <Match when={current().actionKind === "shell"}>
                    Runs the shell command directly in the automation's folder on each trigger.
                  </Match>
                  <Match when={current().approvalMode === "hold"}>
                    When a step needs your OK, the run pauses and appears in Approvals.
                  </Match>
                  <Match when={true}>
                    Anything that would need your OK is refused automatically, and the reply says what was skipped.
                  </Match>
                </Switch>
              </p>
              <Show when={error()}>
                <p class="lib-error">{error()}</p>
              </Show>
              <div class="actions auto-form-actions">
                <button class="button primary" disabled={busy() || !!problem()} title={problem()} onClick={() => void save()}>
                  {busy() ? "Saving…" : "Save automation"}
                </button>
                <button class="button quiet" disabled={busy()} onClick={() => setDraft(undefined)}>
                  Cancel
                </button>
              </div>
            </section>
          )}
        </Match>
        <Match when={true}>
          <div class="auto-page">
            {/* Describe it: an agent sets it up with the service's automation tools. */}
            <form
              class="auto-describe"
              onSubmit={(event) => {
                event.preventDefault()
                void describe(asked())
              }}
            >
              <input
                ref={askField}
                class="field"
                value={asked()}
                placeholder="Describe a new automation: what should happen, and when"
                aria-label="Describe a new automation"
                onInput={(event) => setAsked(event.currentTarget.value)}
              />
              <button class="button primary" type="submit" disabled={busy() || !asked().trim()}>
                Create
              </button>
            </form>
            <div class="auto-describe-foot">
              <Show
                when={pinned()}
                fallback={<span>An agent sets it up in a new chat and tells you when it first runs.</span>}
              >
                {(id) => (
                  <span class="schedule-who-hint">
                    <Avatar id={id()} size={16} />
                    <span>
                      Run by <strong>{roleLabel(id())}</strong> ·{" "}
                      <button class="link-button" type="button" onClick={() => setPinned(undefined)}>
                        Anyone
                      </button>
                    </span>
                  </span>
                )}
              </Show>
              <span class="spacer" />
              <button class="link-button" type="button" onClick={() => start()}>
                Set up by hand
              </button>
            </div>

            <Show when={error() || jobs.error}>
              <p class="lib-error">
                {error() ||
                  "The background service didn't list automations. Make sure Caimex 2.4.1 or later is running."}
              </p>
            </Show>

            <Show when={!jobs.loading && (!all().length || pinned())}>
              <section class="auto-examples" aria-label="Examples">
                <h4>{pinned() ? `Give ${roleLabel(pinned())} a routine` : "Try one of these"}</h4>
                <For each={EXAMPLES}>
                  {(example) => (
                    <button
                      type="button"
                      class="auto-example"
                      onClick={() => {
                        setAsked(example.text)
                        askField?.focus()
                      }}
                    >
                      <Icon name={example.icon} size={14} />
                      <span>{example.text}</span>
                    </button>
                  )}
                </For>
                <button type="button" class="auto-example" disabled={busy()} onClick={() => void watchMcpEvent()}>
                  <Icon name="plug" size={14} />
                  <span>When a connected MCP server sends an event, do something about it</span>
                </button>
              </section>
            </Show>

            <Show when={jobs.loading && !all().length}>
              <Placeholder rows={4} label="Loading automations" />
            </Show>

            <Show when={all().length > 0}>
              <div class="auto-split">
                <nav class="auto-list" aria-label="Automations">
                  <label class="search auto-search">
                    <Icon name="search" size={13} />
                    <input placeholder="Find an automation" value={query()} onInput={(event) => setQuery(event.currentTarget.value)} />
                  </label>
                  <For each={groups()}>
                    {(group) => {
                      const open = () => group.status !== "done" || showDone() || !!query().trim()
                      return (
                        <section class="auto-group">
                          <Show
                            when={group.status === "done"}
                            fallback={
                              <h4>
                                {GROUP_LABEL[group.status]} <span class="count">{group.items.length}</span>
                              </h4>
                            }
                          >
                            <button type="button" class="auto-group-toggle" aria-expanded={open()} onClick={() => setShowDone(!showDone())}>
                              {GROUP_LABEL.done} <span class="count">{group.items.length}</span>
                              <span class="spacer" />
                              {open() ? "Hide" : "Show"}
                            </button>
                          </Show>
                          <Show when={open()}>
                            <For each={group.items}>
                              {(job) => (
                                <button
                                  type="button"
                                  class="auto-row"
                                  aria-pressed={selected()?.id === job.id}
                                  onClick={() => setPicked(job.id)}
                                >
                                  <span class="auto-row-text">
                                    <span class="auto-row-name truncate">{titleOf(job)}</span>
                                    <span class="auto-row-sub truncate">{subline(job)}</span>
                                  </span>
                                  <Show when={badge(job)}>
                                    {(note) => (
                                      <span class="auto-pill" data-tone={note().tone}>
                                        <Show when={note().tone === "live"}>
                                          <span class="auto-pill-dot" aria-hidden="true" />
                                        </Show>
                                        {note().text}
                                      </span>
                                    )}
                                  </Show>
                                </button>
                              )}
                            </For>
                          </Show>
                        </section>
                      )
                    }}
                  </For>
                  <Show when={query().trim() && !filtered().length}>
                    <p class="empty small">No automations match "{query()}".</p>
                  </Show>
                </nav>

                <Show when={selected()} fallback={<div class="auto-inspector" />}>
                  {(job) => <Inspector job={job()} />}
                </Show>
              </div>
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  )
}
