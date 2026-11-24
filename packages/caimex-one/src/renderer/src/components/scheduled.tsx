import { createMemo, createResource, createSignal, For, Match, Show, Switch } from "solid-js"
import type { ScheduleInfo, ScheduleRequest } from "../api"
import { relativeTime } from "../format"
import { Icon } from "../icons"
import { pickableRoles, roleLabel } from "../threads"
import type { Workspace } from "../workspace"

// Library → Scheduled. Work the assistant does on its own at set times: a morning brief,
// a check every few hours, a weekly report. Each job is one thread in its own folder; every
// run is a new turn in it, so you can open the thread, read what it did and reply. Jobs run
// on the service's scheduler, so they keep running with this window closed, while the Mac
// is awake. Nobody is there to approve anything during a run, so a job's thread is marked
// unattended: whatever would need your OK is refused, and the reply says what was skipped.

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

// Added to every job's instructions, so a run that finds something says so out loud.
const NOTIFY =
  "\n\nThis runs on a schedule while I may be away. If something needs my attention, send me a notification with the notify tool; if nothing does, don't."
const shown = (prompt: string) => prompt.replace(NOTIFY, "")

type Kind = "once" | "every" | "daily" | "weekdays" | "weekly" | "cron"
type ApprovalMode = "hold" | "deny"
type Draft = {
  name: string
  prompt: string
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

const STARTERS: { label: string; about: string; draft: Partial<Draft> }[] = [
  {
    label: "Morning brief",
    about: "Weekdays at 8: what needs you today",
    draft: {
      name: "Morning brief",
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
    draft: {
      name: "Keep an eye on",
      kind: "every",
      every: 3,
      unit: "hours",
      role: "research",
      prompt:
        "Check [what to watch, e.g. replies from the bank, the status page of our gateway, news about our competitors]. Compare with what you found last time in this thread. If something changed that I should know about, tell me what and why it matters. If nothing did, reply only: Nothing new.",
    },
  },
  {
    label: "Weekly report",
    about: "Fridays at 4: a summary of the week",
    draft: {
      name: "Weekly report",
      kind: "weekly",
      day: 5,
      time: "16:00",
      role: "writer",
      prompt:
        "Write my weekly report: what got done this week, what is still open, and what is next week. Use what you can find in my connections and in this folder, and save it as a file in reports/.",
    },
  },
]

const blank = (): Draft => ({
  name: "",
  prompt: "",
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

function whenOf(draft: Draft): ScheduleRequest["when"] {
  const [hour, minute] = draft.time.split(":").map((part) => Number(part) || 0)
  const tz = ZONE
  switch (draft.kind) {
    case "once":
      return { at: draft.at, tz }
    case "every":
      return { every: `${Math.max(1, draft.every)} ${draft.unit}`, tz }
    case "daily":
      return { cron: `${minute} ${hour} * * *`, tz }
    case "weekdays":
      return { cron: `${minute} ${hour} * * 1-5`, tz }
    case "weekly":
      return { cron: `${minute} ${hour} * * ${draft.day}`, tz }
    case "cron":
      return { cron: draft.cron.trim(), tz }
  }
}

const pad = (value: string) => value.padStart(2, "0")
const clock = (hour: string, minute: string) => `${pad(hour)}:${pad(minute)}`

// The schedule in words, for the ones this page makes; anything else shows as written.
export function describeWhen(when: ScheduleInfo["when"]) {
  if (when.type === "every") {
    const [count, unit] = when.every.split(" ")
    return count === "1" ? `Every ${unit.replace(/s$/, "")}` : `Every ${when.every}`
  }
  if (when.type === "in") return `Once, ${when.in} after it was made`
  if (when.type === "at") return `Once, ${new Date(when.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
  const match = /^(\d+) (\d+) \* \* (\*|1-5|[0-6])$/.exec(when.cron.trim())
  if (!match) return `On the schedule ${when.cron}`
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

const OUTCOMES: Record<NonNullable<ScheduleInfo["lastOutcome"]>, string> = {
  fired: "ran",
  late: "ran late (the Mac was asleep or busy)",
  checked: "checked, nothing to do",
  expired: "ended",
  skipped: "skipped",
  disabled: "skipped: scheduled work was off",
  failed: "failed",
}

export function Scheduled(props: { ws: Workspace; onOpen: (sessionID: string) => void }) {
  const ws = props.ws
  const api = () => ws.api()
  const [enabled, { refetch: recheck }] = createResource(() => window.caimex.schedules.enabled())
  const [jobs, { refetch }] = createResource(
    () => enabled() === true,
    async (on) => (on ? api().schedules() : []),
  )
  const [draft, setDraft] = createSignal<Draft>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string>()
  const [ran, setRan] = createSignal<string>()

  const roles = createMemo(() => pickableRoles(ws.catalog().agents))
  const titleOf = (job: ScheduleInfo) =>
    job.name || (job.sessionID ? ws.threadTitle(job.sessionID) : undefined) || "Scheduled job"
  const list = createMemo(() =>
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
      // The service picks the setting up from its config file a moment later.
      for (let attempt = 0; attempt < 10; attempt++) {
        if (await api().schedules().then(() => true, () => false)) break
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
    if (!roleIDs.includes(next.role)) next.role = roleIDs.includes("research") ? "research" : (roleIDs[0] ?? "")
    setDraft(next)
  }
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => current && { ...current, [key]: value })

  const jobMeta = (job: ScheduleInfo) => {
    if (!job.sessionID) return undefined
    const session = ws.sessions.list.find((item) => item.id === job.sessionID)
    return (session?.metadata as { caimexJob?: { approvalMode?: ApprovalMode; maxCostUsd?: number; timeoutMs?: number } } | undefined)
      ?.caimexJob
  }

  const problem = () => {
    const current = draft()
    if (!current) return
    if (!current.name.trim()) return "Give the job a name."
    if (!current.prompt.trim()) return "Say what it should do."
    if (current.kind === "once" && !current.at) return "Pick when it should run."
    if (current.kind === "cron" && current.cron.trim().split(/\s+/).length !== 5) return "A cron schedule has five parts."
    if (current.maxCostUsd.trim()) {
      const cost = Number(current.maxCostUsd)
      if (!Number.isFinite(cost) || cost <= 0) return "Max spend must be a positive dollar amount."
    }
    if (current.timeoutMinutes.trim()) {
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
      const session = await api().createSession({
        directory,
        model: ws.newModel(),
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
      await api().createSchedule({
        sessionID: session.id,
        name: current.name.trim(),
        when: whenOf(current),
        prompt: current.prompt.trim() + NOTIFY,
      })
      setDraft(undefined)
      await refetch()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function act(job: ScheduleInfo, action: "pause" | "resume" | "remove" | "run") {
    setError(undefined)
    try {
      if (action === "pause") await api().pauseSchedule(job.id)
      if (action === "resume") await api().resumeSchedule(job.id)
      if (action === "remove") await api().removeSchedule(job.id)
      if (action === "run" && job.sessionID) {
        await api().prompt(job.sessionID, job.action.prompt, [], "steer")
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
            <h3>Scheduled work</h3>
            <p class="lib-hint">
              Let the assistant work at set times while you get on with other things: a brief every morning, a check every
              few hours that only speaks up when something changed, a report every Friday. Jobs keep running with this
              window closed, as long as the Mac is awake.
            </p>
            <button class="button primary" disabled={busy()} onClick={() => void enable()}>
              {busy() ? "Turning on…" : "Turn on scheduled work"}
            </button>
          </section>
        </Match>
        <Match when={draft()}>
          {(current) => (
            <section class="lib-group schedule-form">
              <h3>{current().name.trim() || "New scheduled job"}</h3>
              <label class="form-row">
                <span>Name</span>
                <input
                  class="field"
                  value={current().name}
                  placeholder="Morning brief, Watch the bank, Friday report…"
                  onInput={(event) => set("name", event.currentTarget.value)}
                />
              </label>
              <label class="form-row tall">
                <span>What it should do each time</span>
                <textarea
                  class="field"
                  value={current().prompt}
                  placeholder="Write it as you would ask in a chat. Say what to do when there is nothing to report."
                  onInput={(event) => set("prompt", event.currentTarget.value)}
                />
              </label>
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
                        value={current().every}
                        onInput={(event) => set("every", Number(event.currentTarget.value))}
                      />
                    </label>
                    <label class="form-row">
                      <span>&nbsp;</span>
                      <select class="field" value={current().unit} onChange={(event) => set("unit", event.currentTarget.value as Draft["unit"])}>
                        <option value="minutes">minutes</option>
                        <option value="hours">hours</option>
                        <option value="days">days</option>
                      </select>
                    </label>
                  </Match>
                  <Match when={current().kind === "once"}>
                    <label class="form-row">
                      <span>On</span>
                      <input class="field" type="datetime-local" value={current().at} onInput={(event) => set("at", event.currentTarget.value)} />
                    </label>
                  </Match>
                  <Match when={current().kind === "cron"}>
                    <label class="form-row">
                      <span>Minute hour day month weekday</span>
                      <input class="field" value={current().cron} onInput={(event) => set("cron", event.currentTarget.value)} />
                    </label>
                  </Match>
                </Switch>
                <label class="form-row">
                  <span>Who does it</span>
                  <select class="field" value={current().role} onChange={(event) => set("role", event.currentTarget.value)}>
                    <For each={roles()}>{(agent) => <option value={agent.id}>{roleLabel(agent.id)}</option>}</For>
                  </select>
                </label>
              </div>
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
              <p class="lib-hint">
                Times are {ZONE}.{" "}
                {current().approvalMode === "hold"
                  ? "When a step needs your OK, the run pauses and appears in Approvals."
                  : "Anything that would need your OK is refused automatically, and the reply says what was skipped."}
              </p>
              <Show when={error()}>
                <p class="lib-error">{error()}</p>
              </Show>
              <div class="dialog-actions spread">
                <span class="lib-hint">{problem() ?? ""}</span>
                <span class="actions">
                  <button class="button quiet" onClick={() => setDraft(undefined)}>
                    Cancel
                  </button>
                  <button class="button primary" disabled={busy() || !!problem()} onClick={() => void save()}>
                    {busy() ? "Saving…" : "Schedule it"}
                  </button>
                </span>
              </div>
            </section>
          )}
        </Match>
        <Match when={enabled()}>
          <div class="history-tools">
            <span class="lib-hint">Runs while the Mac is awake, with this window open or closed.</span>
            <span class="spacer" />
            <button class="button primary" onClick={() => start()}>
              <Icon name="plus" size={13} /> New job
            </button>
          </div>
          <Show when={error()}>
            <p class="lib-error">{error()}</p>
          </Show>
          <Show when={jobs.error}>
            <p class="lib-hint">
              The service didn't list its jobs ({String((jobs.error as Error)?.message ?? jobs.error)}). Scheduled work
              needs the Caimex service that comes with this app.
            </p>
          </Show>
          <For
            each={list()}
            fallback={
              <Show when={!jobs.loading && !jobs.error}>
                <section class="lib-group">
                  <p class="lib-hint">Nothing scheduled yet. Start from one of these, or make your own.</p>
                  <div class="starters">
                    <For each={STARTERS}>
                      {(starter) => (
                        <button class="starter" onClick={() => start(starter.draft)}>
                          <Icon name="clock" size={15} />
                          <span>
                            <strong>{starter.label}</strong>
                            <span>{starter.about}</span>
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </section>
              </Show>
            }
          >
            {(job) => (
              <div class="history-item schedule-item" classList={{ paused: job.status !== "active" }}>
                <div class="schedule-head">
                  <Icon name="clock" size={14} />
                  <strong class="truncate">{titleOf(job)}</strong>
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
                  <Show when={job.sessionID}>
                    <button class="ghost" title="Open its thread" onClick={() => props.onOpen(job.sessionID!)}>
                      Open
                    </button>
                  </Show>
                  <Show when={job.status !== "done"}>
                    <button class="ghost" title="Run it now, outside its schedule" onClick={() => void act(job, "run")}>
                      {ran() === job.id ? "Started" : "Run now"}
                    </button>
                  </Show>
                  <Show when={job.status === "active"}>
                    <button class="ghost" title="Pause" onClick={() => void act(job, "pause")}>
                      <Icon name="pause" size={13} />
                    </button>
                  </Show>
                  <Show when={job.status === "paused"}>
                    <button class="ghost" title="Resume" onClick={() => void act(job, "resume")}>
                      <Icon name="play" size={13} />
                    </button>
                  </Show>
                  <button
                    class="ghost"
                    title="Delete the schedule (its thread stays)"
                    onClick={() =>
                      ws.confirm({
                        title: `Delete “${titleOf(job)}”?`,
                        body: "It stops running. Its thread and everything it made stay where they are.",
                        action: "Delete",
                        danger: true,
                        run: () => void act(job, "remove"),
                      })
                    }
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
                <p class="schedule-prompt">{shown(job.action.prompt)}</p>
                <div class="history-meta">
                  <span>{describeWhen(job.when)}</span>
                  <span>
                    {job.status === "paused"
                      ? "Paused"
                      : job.status === "done"
                        ? "Finished"
                        : job.nextDueAt
                          ? `Next ${upcoming(job.nextDueAt)}`
                          : ""}
                  </span>
                  <Show when={job.lastFiredAt}>
                    <span classList={{ "schedule-failed": job.lastOutcome === "failed" }}>
                      Last {OUTCOMES[job.lastOutcome ?? "fired"]} {relativeTime(job.lastFiredAt!)}
                      {job.lastOutcome === "failed" && job.lastOutput ? `: ${job.lastOutput}` : ""}
                    </span>
                  </Show>
                </div>
              </div>
            )}
          </For>
        </Match>
      </Switch>
    </div>
  )
}
