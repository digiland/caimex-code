import { createStore, produce } from "solid-js/store"
import {
  isAssistant,
  type Api,
  type AssistantMessage,
  type DaemonEvent,
  type Message,
  type Part,
  type PermissionRequest,
  type QuestionRequest,
  type ReasoningPart,
  type TextPart,
  type ToolPart,
} from "./api"

export type Attachment = { uri: string; name: string }
export type Pending = { key: string; text: string; time: number; files: Attachment[] }
// A prompt the daemon accepted but never started answering (see `watch`).
export type Stalled = { messageID: string; text: string; files: Attachment[] }

// A message sent while the thread was working, not yet read by it.
export type Held = { id: string; text: string; delivery: "steer" | "queue" }

export type Conversation = {
  status: "loading" | "ready" | "error"
  error?: string
  messages: Message[]
  // Prompts sent from here that the daemon has not yet echoed back as `prompted`.
  pending: Pending[]
  held: Held[]
  hasMore: boolean
  // Open requests the agent is blocked on until someone answers.
  questions: QuestionRequest[]
  permissions: PermissionRequest[]
  // History from the v1 engine, read-only: shown above, but not part of the model's context.
  stalled?: Stalled
}

// Live events are named `session.<kind>` — `session.text.delta`,
// `session.step.started`, and so on. They were briefly `session.next.*` while the
// v2 engine was landing; listening for that older prefix means nothing matches and
// no live event is ever applied, which looks exactly like a session that starts a
// run and then hangs forever.
const PREFIX = "session."
const SETTLE_MS = 2500
const STALL_MS = 10_000
// Forms (questions) and permissions are requests the run is parked on. Their event
// names and payloads have changed with every daemon release (`session.form.asked`,
// `form.created`, `permission.asked`, …), so an event is only ever taken as a hint that
// something changed: the lists themselves are read back from the daemon.
export const isRequestEvent = (type: string) =>
  /^(session\.)?(form|permission)\.|^(question|permission)\.v2\./.test(type)
export const eventSession = (event: DaemonEvent) =>
  event.data.sessionID ?? (event.data.form as { sessionID?: string } | undefined)?.sessionID

// `api` is read on every call: after a daemon restart the app swaps in a new client.
export function createConversations(api: () => Api) {
  const [state, setState] = createStore<Record<string, Conversation>>({})
  // Events for a session whose history is still loading, replayed once it lands.
  const queued = new Map<string, DaemonEvent[]>()
  let sent = 0
  // Inbox items seen delivered, for a send whose reply arrives after its delivery.
  const delivered = new Set<string>()
  // Queued notices by inbox id, until delivered (see "inbox.enqueued" below).
  const notices = new Map<string, { text?: string; metadata?: unknown }>()
  const watchers = new Map<string, ReturnType<typeof setTimeout>>()

  async function load(sessionID: string, options: { force?: boolean; directory?: string } = {}) {
    const current = state[sessionID]
    if (current && !options.force && current.status !== "error") return
    queued.set(sessionID, [])
    if (!current)
      setState(sessionID, {
        status: "loading",
        messages: [],
        pending: [],
        held: [],
        hasMore: false,
        questions: [],
        permissions: [],
      })
    else setState(sessionID, { status: "loading", error: undefined })
    try {
      const [page, held, questions, permissions] = await Promise.all([
        api().messages(sessionID),
        api()
          .inbox(sessionID)
          .catch(() => []),
        api()
          .questions(sessionID)
          .catch(() => []),
        api()
          .permissions(sessionID)
          .catch(() => []),
      ])
      setState(sessionID, {
        status: "ready",
        messages: page.messages,
        // The newest messages can still be sitting in the inbox, unread.
        held: held.filter((item) => !page.messages.some((message) => message.id === item.id)),
        hasMore: page.hasMore,
        questions,
        permissions,
      })
      // Deltas are skipped on replay: the history already holds some of that text and
      // each part's `ended` event carries the authoritative full text anyway.
      // Take the held events first: replaying them while they are still held would
      // hold each one again, forever.
      const waited = queued.get(sessionID) ?? []
      queued.delete(sessionID)
      // A step the loaded history already holds in full needs nothing replayed: its
      // parts carry no ids to match against, so replaying would add them twice.
      const finished = new Set(
        page.messages.filter((message) => isAssistant(message) && message.time.completed).map((message) => message.id),
      )
      for (const event of waited)
        if (!event.type.endsWith(".delta") && !finished.has(event.data.assistantMessageID as string)) apply(event)
    } catch (error) {
      console.warn("[conversations] load failed", sessionID, error)
      // The daemon answers a session whose folder was deleted with a bare 500, which the
      // browser then reports as a CORS failure. Say what actually happened.
      const gone = options.directory !== undefined && !(await window.caimex.exists(options.directory))
      setState(sessionID, {
        status: "error",
        error: gone
          ? `The folder this session ran in no longer exists: ${options.directory}`
          : error instanceof Error
            ? error.message
            : String(error),
      })
    } finally {
      queued.delete(sessionID)
    }
  }

  function apply(event: DaemonEvent) {
    const request = isRequestEvent(event.type)
    if (!event.type.startsWith(PREFIX) && !request) return
    const sessionID = eventSession(event)
    if (!sessionID) return
    const waiting = queued.get(sessionID)
    if (waiting) {
      waiting.push(event)
      return
    }
    if (state[sessionID]?.status !== "ready") return
    if (request) return void refreshRequests(sessionID)
    const kind = event.type.slice(PREFIX.length)
    if (kind === "step.started") {
      clearTimeout(watchers.get(sessionID))
      watchers.delete(sessionID)
      if (state[sessionID].stalled) setState(sessionID, "stalled", undefined)
    }
    // The echo may come from another client (the CLI, the other desktop app), so only
    // clear a pending prompt this window actually sent.
    if (kind === "prompted") {
      const text = (event.data.prompt as { text?: string } | undefined)?.text
      const index = state[sessionID].pending.findIndex((item) => item.text === text)
      if (index !== -1) setState(sessionID, "pending", (pending) => pending.filter((_, i) => i !== index))
    }
    // A notice the service queues for the thread (a finished image job): its words come
    // with the queueing, and it joins the conversation when it is delivered. Without
    // this an open thread never sees it, and the picture's card waits until a reload.
    if (kind === "inbox.enqueued") {
      const item = event.data.item as { type?: string; payload?: { text?: string; metadata?: unknown } } | undefined
      if (item?.type === "synthetic" && item.payload) notices.set(event.data.inboxID as string, item.payload)
      return
    }
    // A held message has been read: it joins the conversation where the run now is.
    if (kind === "inbox.delivered") {
      const inboxID = event.data.inboxID as string
      delivered.add(inboxID)
      const notice = notices.get(inboxID)
      if (notice) {
        notices.delete(inboxID)
        setState(
          sessionID,
          "messages",
          produce((messages) => {
            if (messages.some((message) => message.id === inboxID)) return
            messages.push({
              type: "synthetic",
              id: inboxID,
              text: notice.text ?? "",
              metadata: notice.metadata,
              time: { created: event.created ?? Date.now() },
            } as Message)
          }),
        )
        return
      }
      const item = state[sessionID].held.find((held) => held.id === inboxID)
      if (!item) return
      setState(
        sessionID,
        produce((conversation) => {
          conversation.held = conversation.held.filter((held) => held.id !== inboxID)
          if (!conversation.messages.some((message) => message.id === inboxID))
            conversation.messages.push({
              type: "user",
              id: inboxID,
              text: item.text,
              time: { created: event.created ?? Date.now() },
            })
        }),
      )
      return
    }
    // The event's own clock, so step timings are the daemon's and not this window's.
    const data = { ...event.data, timestamp: event.data.timestamp ?? event.created }
    setState(
      sessionID,
      "messages",
      produce((messages) => reduce(messages, kind, data)),
    )
  }

  // `fresh`: the session's folder was only just loaded by the daemon. Its first run can
  // go out before the folder's provider setup settles and fail silently (the daemon
  // records the message but never answers). Letting the folder settle first avoids it.
  async function send(
    sessionID: string,
    text: string,
    options: { files?: Attachment[]; fresh?: { directory: string }; delivery?: "steer" | "queue" } = {},
  ) {
    const files = options.files ?? []
    const pending = { key: `pending-${++sent}`, text, time: Date.now(), files }
    setState(sessionID, "pending", (list) => [...list, pending])
    setState(sessionID, "stalled", undefined)
    try {
      if (options.fresh) {
        await api()
          .warm(options.fresh.directory)
          .catch(() => {})
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
      }
      // Where the message belongs: a fast model can start answering before the POST
      // below returns, and its reply must still land after the question, not before.
      const at = state[sessionID]?.messages.length ?? 0
      const messageID = await api().prompt(sessionID, text, files, options.delivery)
      // The daemon does not echo an accepted prompt back as an event, so the
      // message is placed here from what the POST returned. Without this the
      // pending bubble never clears: it stays stranded below the reply, and
      // because a pending prompt counts as busy, the composer reads "Working…"
      // for the rest of the session.
      setState(
        sessionID,
        produce((conversation) => {
          conversation.pending = conversation.pending.filter((item) => item.key !== pending.key)
          // Sent mid-run, it waits its turn; it is shown as waiting until the run reads it.
          if (options.delivery && !delivered.has(messageID)) {
            if (!conversation.held.some((item) => item.id === messageID))
              conversation.held.push({ id: messageID, text, delivery: options.delivery })
            return
          }
          if (!conversation.messages.some((message) => message.id === messageID))
            conversation.messages.splice(Math.min(at, conversation.messages.length), 0, {
              type: "user",
              id: messageID,
              text,
              files,
              time: { created: Date.now() },
            })
        }),
      )
      if (!options.delivery) watch(sessionID, { messageID, text, files })
    } catch (error) {
      setState(sessionID, "pending", (list) => list.filter((item) => item.key !== pending.key))
      throw error
    }
  }

  // If no reply has started a while after the daemon accepted a prompt, it was dropped
  // (the failure above, or any other silent one). Say so instead of spinning forever.
  function watch(sessionID: string, prompt: Stalled) {
    clearTimeout(watchers.get(sessionID))
    watchers.set(
      sessionID,
      setTimeout(() => {
        watchers.delete(sessionID)
        const messages = state[sessionID]?.messages ?? []
        const index = messages.findIndex((message) => message.id === prompt.messageID)
        const answered = index !== -1 && messages.slice(index + 1).some(isAssistant)
        if (!answered) setState(sessionID, "stalled", prompt)
      }, STALL_MS),
    )
  }

  async function retry(sessionID: string) {
    const stalled = state[sessionID]?.stalled
    if (!stalled) return
    await send(sessionID, stalled.text, { files: stalled.files })
  }

  // Take a waiting message back, or change when it will be read.
  async function cancelHeld(sessionID: string, inboxID: string) {
    await api().inboxCancel(sessionID, inboxID)
    setState(sessionID, "held", (list) => list.filter((item) => item.id !== inboxID))
  }
  async function deliverHeld(sessionID: string, inboxID: string, delivery: "steer" | "queue") {
    await api().inboxDeliver(sessionID, inboxID, delivery)
    setState(sessionID, "held", (item) => item.id === inboxID, "delivery", delivery)
  }

  async function refreshRequests(sessionID: string) {
    const [questions, permissions] = await Promise.all([
      api()
        .questions(sessionID)
        .catch(() => undefined),
      api()
        .permissions(sessionID)
        .catch(() => undefined),
    ])
    if (state[sessionID]?.status !== "ready") return
    if (questions) setState(sessionID, "questions", questions)
    if (permissions) setState(sessionID, "permissions", permissions)
  }

  // Optimistically clear a request once answered; the replied event confirms it.
  function settle(sessionID: string, kind: "questions" | "permissions", id: string) {
    if (kind === "questions") setState(sessionID, "questions", (list) => list.filter((item) => item.id !== id))
    else setState(sessionID, "permissions", (list) => list.filter((item) => item.id !== id))
  }

  // Drop everything held for a session that no longer exists.
  function forget(sessionID: string) {
    queued.delete(sessionID)
    clearTimeout(watchers.get(sessionID))
    watchers.delete(sessionID)
    setState(
      produce((all) => {
        delete all[sessionID]
      }),
    )
  }

  return { state, load, apply, send, retry, settle, forget, refreshRequests, cancelHeld, deliverHeld }
}

// Busy: the daemon reports a run in progress, or a prompt from here hasn't landed yet.
export function isBusy(conversation: Conversation | undefined, running: boolean) {
  return running || (conversation?.pending.length ?? 0) > 0
}

function reduce(messages: Message[], kind: string, data: DaemonEvent["data"]) {
  const d = data as Record<string, any>
  const at = typeof d.timestamp === "number" ? d.timestamp : Date.now()
  const assistant = () => messages.filter(isAssistant).find((message) => message.id === d.assistantMessageID)
  // Daemon 2.2 names a tool call by `id` and a stretch of text by its `ordinal` within
  // the step; 2.1 used `callID` and `textID`. Read either, or two calls made at once
  // land on one line.
  if (d.callID === undefined) d.callID = d.id
  if (d.textID === undefined && d.ordinal !== undefined) d.textID = `text-${d.ordinal}`
  if (d.reasoningID === undefined && d.ordinal !== undefined) d.reasoningID = `reasoning-${d.ordinal}`
  if (d.structured === undefined) d.structured = d.metadata
  const part = <T extends Part>(type: T["type"], id: string) =>
    assistant()?.content.find((item): item is T => item.type === type && item.id === id)

  switch (kind) {
    // A notice the service adds to the thread (a finished image job, a goal round).
    // The event carries no message id; the job's, or the time, stands in until the
    // thread is next loaded from the service.
    case "synthetic": {
      const id = `synthetic-${d.metadata?.jobID ?? at}`
      if (messages.some((message) => message.id === id)) return
      messages.push({ type: "synthetic", id, text: d.text, metadata: d.metadata, time: { created: at } } as Message)
      return
    }
    case "prompted": {
      if (messages.some((message) => message.id === d.messageID)) return
      messages.push({
        type: "user",
        id: d.messageID,
        text: d.prompt?.text ?? "",
        files: d.prompt?.files,
        time: { created: at },
      })
      return
    }
    case "step.started": {
      for (const message of messages.filter(isAssistant))
        if (message.id !== d.assistantMessageID && !message.time.completed) message.time.completed = at
      if (assistant()) return
      messages.push({
        type: "assistant",
        id: d.assistantMessageID,
        agent: d.agent,
        model: d.model,
        content: [],
        time: { created: at },
      })
      return
    }
    case "step.ended": {
      const message = assistant()
      if (!message) return
      message.time.completed = at
      message.retry = undefined
      message.finish = d.finish
      message.tokens = d.tokens
      return
    }
    case "step.failed": {
      const message = assistant()
      if (!message) return
      message.time.completed = at
      message.finish = "error"
      message.error = d.error
      return
    }
    case "retry.scheduled": {
      const message = assistant()
      if (message) message.retry = { attempt: d.attempt, at: d.at, error: d.error }
      return
    }
    case "text.started":
      if (!part<TextPart>("text", d.textID)) assistant()?.content.push({ type: "text", id: d.textID, text: "" })
      return
    case "text.delta": {
      const item = part<TextPart>("text", d.textID)
      if (item) item.text += d.delta
      return
    }
    case "text.ended": {
      const item = part<TextPart>("text", d.textID)
      if (item) item.text = d.text
      return
    }
    case "reasoning.started":
      if (!part<ReasoningPart>("reasoning", d.reasoningID))
        assistant()?.content.push({ type: "reasoning", id: d.reasoningID, text: "", time: { created: at } })
      return
    case "reasoning.delta": {
      const item = part<ReasoningPart>("reasoning", d.reasoningID)
      if (item) item.text += d.delta
      return
    }
    case "reasoning.ended": {
      const item = part<ReasoningPart>("reasoning", d.reasoningID)
      if (!item) return
      item.text = d.text
      item.time = { created: item.time?.created ?? at, completed: at }
      return
    }
    case "tool.input.started":
      if (!part<ToolPart>("tool", d.callID))
        assistant()?.content.push({
          type: "tool",
          id: d.callID,
          name: d.name,
          state: { status: "pending" },
          time: { created: at },
        })
      return
    case "tool.called": {
      const item = part<ToolPart>("tool", d.callID)
      if (!item) return
      item.name = d.tool ?? item.name
      item.state = { status: "running", input: d.input, structured: {}, content: [] }
      item.time = { ...item.time, ran: at }
      return
    }
    case "tool.progress": {
      const item = part<ToolPart>("tool", d.callID)
      if (!item || item.state.status !== "running") return
      item.state.structured = d.structured
      item.state.content = d.content
      return
    }
    case "tool.success": {
      const item = part<ToolPart>("tool", d.callID)
      if (!item) return
      item.state = { status: "completed", input: item.state.input, structured: d.structured, content: d.content }
      item.time = { ...item.time, completed: at }
      return
    }
    case "tool.failed": {
      const item = part<ToolPart>("tool", d.callID)
      if (!item) return
      item.state = { status: "error", input: item.state.input, error: d.error, content: [] }
      item.time = { ...item.time, completed: at }
      return
    }
  }
}
