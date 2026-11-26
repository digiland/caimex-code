import { createEffect, createMemo, createResource, createSignal, For, Match, on, Show, Switch } from "solid-js"
import { automationThread, type AutomationInfo, type AutomationRequest, type Session } from "../api"
import { isOwnAgent } from "../avatars"
import { relativeTime } from "../format"
import { Icon } from "../icons"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"
import { Avatar } from "./agents-page"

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
type Filter = "all" | "scheduled" | "events" | "scripts"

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

function actionLabel(action: AutomationInfo["action"]) {
  if (action.type === "code") return "Code Mode"
  if (action.type === "shell") return "Shell"
  if (action.to && "subagent" in action.to) return `Prompt · ${action.to.subagent}`
  return "Prompt"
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
  const [draft, setDraft] = createSignal<Draft>()
  const [filter, setFilter] = createSignal<Filter>("all")
  const [expanded, setExpanded] = createSignal<string>()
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

  const list = createMemo(() => {
    const mode = filter()
    if (mode === "events") return all().filter((job) => job.trigger.type === "event")
    if (mode === "scheduled") return all().filter((job) => job.trigger.type !== "event")
    if (mode === "scripts") return all().filter((job) => job.action.type === "code" || job.action.type === "shell")
    return all()
  })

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
      setError(cause instanceof Error ? cause.message : String(cause))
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
              <div class="actions">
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
          <div class="schedule-bar">
            <div>
              <h3>Automations</h3>
              <Show
                when={pinned()}
                fallback={
                  <p class="lib-hint">Prompts, shell commands, and Code Mode scripts running on schedules or MCP events.</p>
                }
              >
                {(id) => (
                  <p class="lib-hint schedule-who-hint">
                    <Avatar id={id()} size={18} />
                    <span>
                      New automations here are run by <strong>{roleLabel(id())}</strong>.{" "}
                      <button class="link-button" onClick={() => setPinned(undefined)}>
                        Anyone
                      </button>
                    </span>
                  </p>
                )}
              </Show>
            </div>
            <div class="schedule-bar-actions">
              <button class="button quiet" disabled={busy()} onClick={() => void watchMcpEvent()} title="Ask an agent to subscribe to an MCP server event">
                <Icon name="plug" size={13} />
                Watch MCP event
              </button>
              <button class="button primary" onClick={() => start()}>
                New automation
              </button>
            </div>
          </div>

          <Show when={all().length > 0}>
            <div class="filters auto-filters" role="tablist">
              {(
                [
                  ["all", `All (${all().length})`],
                  ["scheduled", "Scheduled"],
                  ["events", "MCP Events"],
                  ["scripts", "Code & Shell"],
                ] as [Filter, string][]
              ).map(([id, label]) => (
                <button role="tab" aria-selected={filter() === id} onClick={() => setFilter(id)}>
                  {label}
                </button>
              ))}
            </div>
          </Show>

          <Show when={error() || jobs.error}>
            <p class="lib-error">
              {error() ||
                "The background service didn't list automations. Make sure Caimex 2.4+ is running and experimental.automations is on."}
            </p>
          </Show>

          <Show when={!jobs.loading && !jobs.error && (!all().length || pinned())}>
            <section class="lib-group">
              <h4>{pinned() ? `Give ${roleLabel(pinned())} a routine` : "Start from a template"}</h4>
              <div class="starters">
                <For each={STARTERS}>
                  {(starter) => (
                    <button class="starter" onClick={() => start(starter.draft)}>
                      <span class="starter-top">
                        <strong>{starter.label}</strong>
                        <span class="schedule-badge">{starter.badge}</span>
                      </span>
                      <span class="starter-about">{starter.about}</span>
                    </button>
                  )}
                </For>
              </div>
            </section>
          </Show>

          <div class="schedule-list">
            <For each={list()}>
              {(job) => {
                const thread = () => automationThread(job)
                const isCodeOrShell = () => job.action.type === "code" || job.action.type === "shell"
                const isOpen = () => expanded() === job.id
                return (
                  <div class="schedule-row" classList={{ paused: job.status !== "active" }}>
                    <div class="schedule-head">
                      <Icon
                        name={job.trigger.type === "event" ? "plug" : job.action.type === "code" ? "code" : job.action.type === "shell" ? "wrench" : "clock"}
                        size={14}
                      />
                      <strong class="truncate">{titleOf(job)}</strong>
                      <Show when={automationAgent(job, ws.sessions.list)}>
                        {(agent) => (
                          <span class="schedule-who" title={`Run by ${roleLabel(agent())}`}>
                            <Avatar id={agent()} size={16} />
                            {roleLabel(agent())}
                          </span>
                        )}
                      </Show>
                      <span class="schedule-badge kind">{actionLabel(job.action)}</span>
                      <Show when={job.trigger.type === "event"}>
                        <span class="schedule-badge event">MCP Event</span>
                      </Show>
                      <Show when={jobMeta(job)}>
                        {(meta) => (
                          <span class="schedule-badge">
                            {meta().approvalMode === "hold" ? "Holds approvals" : "Auto-refuse"}
                            {meta().maxCostUsd ? ` · $${meta().maxCostUsd!.toFixed(2)}` : ""}
                            {meta().timeoutMs ? ` · ${Math.max(1, Math.round(meta().timeoutMs! / 60_000))}m` : ""}
                          </span>
                        )}
                      </Show>
                      <span class="spacer" />
                      <Show when={isCodeOrShell() || job.state !== undefined || job.lastOutput}>
                        <button class="ghost" onClick={() => setExpanded(isOpen() ? undefined : job.id)}>
                          {isOpen() ? "Hide" : "Inspect"}
                        </button>
                      </Show>
                      <Show when={thread()}>
                        {(id) => (
                          <button class="ghost" title="Open its thread" onClick={() => props.onOpen(id())}>
                            Open
                          </button>
                        )}
                      </Show>
                      <Show when={job.status !== "done" && job.action.type === "prompt" && thread()}>
                        <button class="ghost" title="Run it now, outside its schedule" onClick={() => void act(job, "run")}>
                          {ran() === job.id ? "Started" : "Run now"}
                        </button>
                      </Show>
                      <Show when={job.status === "active"}>
                        <button class="ghost" onClick={() => void act(job, "pause")}>
                          Pause
                        </button>
                      </Show>
                      <Show when={job.status === "paused"}>
                        <button class="ghost" onClick={() => void act(job, "resume")}>
                          Resume
                        </button>
                      </Show>
                      <button class="ghost" title="Delete" onClick={() => void act(job, "remove")}>
                        <Icon name="close" size={13} />
                      </button>
                    </div>
                    <p class="schedule-prompt" classList={{ mono: isCodeOrShell() }}>
                      {summaryOf(job)}
                    </p>
                    <Show when={isOpen()}>
                      <div class="auto-details">
                        <Show when={isCodeOrShell()}>
                          <pre class="ask-what">{summaryOf(job)}</pre>
                        </Show>
                        <Show when={job.state !== undefined}>
                          <div class="auto-detail-block">
                            <span class="auto-detail-label">Persisted state</span>
                            <pre class="ask-what">{JSON.stringify(job.state, null, 2)}</pre>
                          </div>
                        </Show>
                        <Show when={job.lastOutput}>
                          <div class="auto-detail-block">
                            <span class="auto-detail-label">Last output</span>
                            <pre class="ask-what">{job.lastOutput}</pre>
                          </div>
                        </Show>
                      </div>
                    </Show>
                    <div class="history-meta">
                      <span>{describeTrigger(job.trigger)}</span>
                      <span>
                        {job.status === "paused"
                          ? "Paused"
                          : job.status === "done"
                            ? "Finished"
                            : job.trigger.type === "event"
                              ? "Listening"
                              : job.nextDueAt
                                ? `Next ${upcoming(job.nextDueAt)}`
                                : ""}
                      </span>
                      <Show when={job.lastRunAt}>
                        <span classList={{ "schedule-failed": job.lastOutcome === "failed" }}>
                          Last {OUTCOMES[job.lastOutcome ?? "fired"]} {relativeTime(job.lastRunAt!)}
                          {job.lastOutcome === "failed" && job.lastOutput ? `: ${job.lastOutput}` : ""}
                        </span>
                      </Show>
                      <Show when={job.runCount > 0}>
                        <span>
                          {job.runCount} {job.runCount === 1 ? "run" : "runs"}
                        </span>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
          <Show when={all().length > 0 && list().length === 0}>
            <p class="empty">No automations match this filter.</p>
          </Show>
        </Match>
      </Switch>
    </div>
  )
}
