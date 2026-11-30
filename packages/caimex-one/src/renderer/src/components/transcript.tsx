import {
  createContext,
  createMemo,
  createResource,
  createSignal,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  useContext,
} from "solid-js"
import {
  isAssistant,
  isInterruption,
  isUser,
  type AssistantMessage,
  type DiffFile,
  type Rating,
  type Message,
  type Part,
  type ReasoningPart,
  type TextPart,
  type ToolPart,
  type UserMessage,
  type LearnedEntry,
} from "../api"
import type { Conversation } from "../conversations"
import { compact, duration, tidyPath } from "../format"
import { continuationRound, goalObjective, isGoalPrompt, withoutMarkers } from "../goals"
import { Icon } from "../icons"
import { Markdown } from "./markdown"
import { forget, learnedIn, LearnedNotes, lessonOf, remember } from "./learned"
import { isVisual, Visual } from "./visual"
import {
  ChatImage,
  EditImageContext,
  ImageRequest,
  ImageResultsContext,
  imageResults,
  isImageJob,
  isImageNotice,
  jobOf,
  KeepImagesContext,
} from "./chat-image"
import { prefs } from "../prefs"
import { local } from "../keys"

// The daemon stores one assistant message per model step, so a single answer can span
// dozens of them. The transcript reads better the way a person thinks of it: you asked,
// it worked for a while, it said something. A reply is every step up to the next
// question, cut into stretches of talk and stretches of work.
type Segment =
  | { key: string; kind: "text"; part: TextPart }
  | { key: string; kind: "work"; parts: (ToolPart | ReasoningPart)[] }
  // A page the agent showed with show_visual: part of what it said, not of its work.
  | { key: string; kind: "visual"; part: ToolPart }
  // A picture the assistant asked the image tool for (chat-image.tsx): where it asked,
  // a placeholder until it is done; where it arrived, the picture.
  | { key: string; kind: "image"; part: ToolPart }
  | { key: string; kind: "picture"; jobID: string }
type Block =
  | { key: string; kind: "user"; message: UserMessage }
  // `turnID` is the question this reply answers: what the service calls a turn.
  | {
      key: string
      kind: "reply"
      turnID?: string
      // What the person said that this reply answers (more than one if they steered it).
      asks: string[]
      steps: AssistantMessage[]
      segments: Segment[]
    }
  | { key: string; kind: "note"; text: string }

// Reads structure only (ids, part types), never text or tool state, so a streaming
// reply re-runs this when a part appears, not on every token.
function blocksOf(messages: Message[]) {
  const blocks: Block[] = []
  let reply: Extract<Block, { kind: "reply" }> | undefined
  let turnID: string | undefined
  let rounds = 0
  let asks: string[] = []
  for (const message of messages) {
    if (isUser(message)) {
      if (reply) asks = []
      asks.push(message.id)
      // A run that was steered mid-way is still one turn, counted from its first question.
      if (reply || !turnID) turnID = message.id
      reply = undefined
      blocks.push({ key: message.id, kind: "user", message })
      continue
    }
    // The service's goal plugin sends its kickoff and each round as notices, not as
    // something the person said.
    const meta = (message as { metadata?: { source?: string } }).metadata
    if (message.type === "synthetic" && meta?.source === "goal") {
      reply = undefined
      rounds++
      blocks.push({
        key: message.id,
        kind: "note",
        text: rounds === 1 ? "Goal set. Working toward it" : `Continuing toward the goal · round ${rounds}`,
      })
      continue
    }
    // A finished picture is shown in the reply at the point it arrived, just before
    // what the assistant says about it; the reply carries on around it.
    if (isImageNotice(message)) {
      const jobID = (message as { metadata?: { jobID?: string } }).metadata?.jobID
      if (reply && jobID) reply.segments.push({ key: message.id, kind: "picture", jobID })
      continue
    }
    if (message.type === "compaction") {
      reply = undefined
      blocks.push({ key: message.id, kind: "note", text: "Earlier conversation was summarized to free up room" })
      continue
    }
    if (!isAssistant(message)) continue
    if (!reply) {
      reply = { key: message.id, kind: "reply", turnID, asks, steps: [], segments: [] }
      blocks.push(reply)
    }
    reply.steps.push(message)
    message.content.forEach((part: Part, index) => {
      const key = `${message.id}:${index}`
      if (part.type === "text") return void reply!.segments.push({ key, kind: "text", part })
      if (isVisual(part)) return void reply!.segments.push({ key, kind: "visual", part: part as ToolPart })
      if (isImageJob(part)) return void reply!.segments.push({ key, kind: "image", part: part as ToolPart })
      const last = reply!.segments.at(-1)
      if (last?.kind === "work") last.parts.push(part)
      else reply!.segments.push({ key, kind: "work", parts: [part] })
    })
  }
  return blocks
}

// Opens a file the thread made in the side panel's Made tab.
const PreviewContext = createContext<(path: string) => void>()

export function Transcript(props: {
  sessionID: string
  conversation: Conversation
  busy: boolean
  // The run is parked on a question or a permission.
  waiting: boolean
  home?: string
  base?: string
  onFork: (messageID: string) => void
  // Edit from here: rewind to before this message and put its text back in the box;
  // `files` puts the agent's file changes since then back too.
  onEdit: (messageID: string, text: string, files: boolean) => void
  canRestoreFiles: boolean
  onRetry: () => void
  turnChanges: (turnID: string) => Promise<DiffFile[]>
  onShowChanges: () => void
  onPreview: (path: string) => void
  // Open a picture in the image studio.
  onEditImage?: (path: string) => void
  // Where learned skills live, to take one back from a reply's "Learned" notes.
  workRoot?: string
  // A chat's folder, where the pictures it makes are kept (unset for code threads).
  keepImagesIn?: string
}) {
  const blocks = createMemo(() => blocksOf(props.conversation.messages))
  // 👍 / 👎 given in this thread, by the id of the reply's last step.
  const [ratings, { mutate: setRatings }] = createResource(
    () => props.sessionID,
    async (sessionID) => new Map((await window.caimex.feedback.session(sessionID)).map((item) => [item.messageID, item])),
  )
  // What the work plugin learned on its own from this thread, refreshed whenever memory changes.
  const [journal, { refetch: refetchJournal }] = createResource(
    () => props.sessionID,
    (sessionID) => window.caimex.memory.learned(sessionID).catch(() => []),
  )
  onCleanup(window.caimex.memory.onChange(() => void refetchJournal()))
  // A 👎 with a note is also a lesson: it goes into the assistant's notes, read with
  // every request, so the next reply starts from it. Taking the rating back takes the
  // lesson back too.
  const rate = async (input: RateInput) => {
    const before = ratings.latest?.get(input.messageID)
    const saved = await window.caimex.feedback.set({ ...input, sessionID: props.sessionID })
    try {
      if (before?.rating === "down" && before.note && before.note !== saved?.note)
        await forget("notes", lessonOf(before.note))
      if (saved?.rating === "down" && saved.note) await remember("notes", lessonOf(saved.note))
    } catch {
      // The rating stands without its lesson; memory may be switched off.
    }
    const next = new Map(ratings.latest ?? [])
    if (saved) next.set(saved.messageID, saved)
    else next.delete(input.messageID)
    setRatings(next)
  }
  // Strings are stable across re-computation where fresh block objects are not, so the
  // list keeps its rows (and their open/closed state) as the reply grows.
  const keys = createMemo(() => blocks().map((block) => block.key))
  const byKey = createMemo(() => new Map(blocks().map((block) => [block.key, block])))
  const lastKey = () => keys().at(-1)
  // Questions after which files changed and the service kept a snapshot of them (it
  // does in git folders): only those offer to put files back when edited.
  const touched = createMemo(() => {
    const found = new Set<string>()
    let wrote = false
    for (const message of [...props.conversation.messages].reverse()) {
      const snapshot = (message as { snapshot?: { start?: string; files?: string[] } }).snapshot
      if (isAssistant(message)) wrote ||= !!snapshot?.start && !!snapshot.files?.length
      if (isUser(message) && wrote) found.add(message.id)
    }
    return found
  })
  // Only the latest turns are asked what they changed; a long history would mean a
  // request per turn just to open the thread.
  const recent = createMemo(
    () =>
      new Set(
        blocks()
          .filter((block) => block.kind === "reply")
          .slice(-4)
          .map((block) => block.key),
      ),
  )

  // Finished image jobs, for the cards that show them.
  const images = createMemo(() => imageResults(props.conversation.messages))

  return (
    <PreviewContext.Provider value={props.onPreview}>
      <ImageResultsContext.Provider value={images}>
      <EditImageContext.Provider value={props.onEditImage}>
      <KeepImagesContext.Provider value={props.keepImagesIn}>
      <div class="transcript" data-ui="transcript">
        <For each={keys()}>
          {(key) => {
            const block = () => byKey().get(key)
            return (
              <Switch>
                <Match when={block()?.kind === "user"}>
                  <UserBubble
                    message={(block() as Extract<Block, { kind: "user" }>).message}
                    onFork={props.onFork}
                    onEdit={props.onEdit}
                    canRestoreFiles={props.canRestoreFiles && touched().has(key)}
                    busy={props.busy}
                  />
                </Match>
                <Match when={block()?.kind === "note"}>
                  <div class="note">{(block() as Extract<Block, { kind: "note" }>).text}</div>
                </Match>
                <Match when={block()?.kind === "reply"}>
                  <Reply
                    block={block() as Extract<Block, { kind: "reply" }>}
                    live={props.busy && key === lastKey()}
                    waiting={props.waiting}
                    home={props.home}
                    base={props.base}
                    turnChanges={recent().has(key) ? props.turnChanges : undefined}
                    onShowChanges={props.onShowChanges}
                    rating={ratings.latest?.get((block() as Extract<Block, { kind: "reply" }>).steps.at(-1)?.id ?? "")}
                    onRate={rate}
                    journal={journal.latest ?? []}
                    workRoot={props.workRoot}
                    onRetry={key === lastKey() && !props.busy ? props.onRetry : undefined}
                  />
                </Match>
              </Switch>
            )
          }}
        </For>
        <For each={props.conversation.pending}>
          {(pending) => (
            <div class="user pending">
              <div class="bubble">{pending.text}</div>
            </div>
          )}
        </For>
        <Show when={props.busy && blocks().at(-1)?.kind !== "reply"}>
          <div class="thinking">
            <span class="pulse" />
            Starting
          </div>
        </Show>
        <Show when={props.conversation.stalled}>
          <div class="problem">
            <span>No reply started. The message was accepted but nothing answered it.</span>
            <button class="link" onClick={props.onRetry}>
              Send again
            </button>
          </div>
        </Show>
      </div>
      </KeepImagesContext.Provider>
      </EditImageContext.Provider>
      </ImageResultsContext.Provider>
    </PreviewContext.Provider>
  )
}

type UserProps = {
  message: UserMessage
  onFork: (messageID: string) => void
  onEdit: (messageID: string, text: string, files: boolean) => void
  canRestoreFiles: boolean
  busy: boolean
}

function UserBubble(props: UserProps) {
  const images = () =>
    ((props.message.files ?? []) as { uri?: string; data?: string; mime?: string; name?: string }[])
      .map((file) => file.uri ?? (file.data && file.mime ? `data:${file.mime};base64,${file.data}` : undefined))
      .filter((uri): uri is string => !!uri && uri.startsWith("data:image/"))
  // The app's own goal nudges are part of the record, but nobody typed them.
  const round = () => continuationRound(props.message.text)
  const goal = () => (isGoalPrompt(props.message.text) ? goalObjective(props.message.text) : undefined)
  return (
    <Show when={round() === undefined} fallback={<div class="note">Continuing toward the goal · round {round()}</div>}>
      <UserSaid {...props} text={goal() ?? props.message.text} goal={goal() !== undefined} images={images()} />
    </Show>
  )
}

function UserSaid(props: UserProps & { text: string; goal: boolean; images: string[] }) {
  const images = () => props.images
  const [editing, setEditing] = createSignal(false)
  return (
    <div class="user" data-message-id={props.message.id}>
      <Show when={images().length}>
        <div class="user-images">
          <For each={images()}>{(uri) => <img src={uri} alt="" />}</For>
        </div>
      </Show>
      <div class="bubble" data-ui="user-message" classList={{ "is-goal": props.goal }}>
        <Show when={props.goal}>
          <span class="bubble-tag">
            <Icon name="flag" size={12} />
            Goal
          </span>
        </Show>
        {props.text}
      </div>
      <div class="user-actions">
        <button class="ghost" title="Copy" onClick={() => void navigator.clipboard.writeText(props.text)}>
          <Icon name="copy" size={13} />
        </button>
        <Show
          when={!editing()}
          fallback={
            <span class="edit-choice">
              <button class="ghost" onClick={() => props.onEdit(props.message.id, props.text, false)}>
                Keep files
              </button>
              <Show when={props.canRestoreFiles}>
                <button
                  class="ghost"
                  title="Also put back what it changed on disk after this message"
                  onClick={() => props.onEdit(props.message.id, props.text, true)}
                >
                  Undo file changes too
                </button>
              </Show>
              <button class="ghost" title="Never mind" onClick={() => setEditing(false)}>
                <Icon name="close" size={12} />
              </button>
            </span>
          }
        >
          <button
            class="ghost"
            title={
              props.busy
                ? "Stop, then edit this message and send it again"
                : "Edit this message and send it again; what came after it goes"
            }
            onClick={() => (props.canRestoreFiles ? setEditing(true) : props.onEdit(props.message.id, props.text, false))}
          >
            Edit
          </button>
          <button class="ghost" title="Branch into a new thread from here" onClick={() => props.onFork(props.message.id)}>
            Branch
          </button>
        </Show>
      </div>
    </div>
  )
}

// The start of a stretch of text, for telling repeated thinking apart: case, spacing
// and punctuation aside.
const opening = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .slice(0, 80)

// Something the assistant said on the way; kept calm and readable without clipping mid-word.
function Aside(props: { text: string }) {
  const [open, setOpen] = createSignal(false)
  const summary = () => props.text.replace(/\s+/g, " ").trim()
  const expandable = () => props.text.includes("\n") || summary().length > 180
  return (
    <Show when={props.text.trim()}>
      <div class="aside" classList={{ open: open() }} data-ui="aside">
        <Show
          when={expandable()}
          fallback={<p class="aside-note">{summary()}</p>}
        >
          <button class="aside-line" aria-expanded={open()} onClick={() => setOpen(!open())}>
            <Icon name={open() ? "chevron" : "right"} size={11} />
            <span class="aside-clamp">{summary()}</span>
          </button>
          <Show when={open()}>
            <Markdown text={props.text} />
          </Show>
        </Show>
      </div>
    </Show>
  )
}

function Reply(props: {
  block: Extract<Block, { kind: "reply" }>
  live: boolean
  waiting: boolean
  home?: string
  base?: string
  turnChanges?: (turnID: string) => Promise<DiffFile[]>
  onShowChanges: () => void
  rating?: Rating
  onRate: (input: RateInput) => Promise<void>
  // What the work plugin learned on its own in this thread.
  journal: LearnedEntry[]
  // Where learned skills live (<work>/.skills), to take one back.
  workRoot?: string
  // Only on the thread's last reply, once it has stopped.
  onRetry?: () => void
}) {
  const keys = createMemo(() => props.block.segments.map((segment) => segment.key))
  const tools = () =>
    props.block.segments.flatMap((segment) =>
      segment.kind === "work" ? segment.parts.filter((part): part is ToolPart => part.type === "tool") : [],
    )
  // What this turn changed on disk, asked once it has finished and only if it could
  // have changed anything.
  const [changes] = createResource(
    () =>
      !props.live &&
      props.turnChanges &&
      props.block.turnID &&
      tools().some((tool) => tierOf(tool.name) === "write" || tierOf(tool.name) === "run")
        ? props.block.turnID
        : undefined,
    (turnID) => props.turnChanges!(turnID),
  )
  const changed = () => (changes.error ? [] : (changes.latest ?? []))
  // While it works, say what it is doing in plain words rather than just "Working".
  const doing = () => {
    const running = tools().findLast((tool) => tool.state.status === "running" || tool.state.status === "pending")
    if (!running) return "Thinking"
    if (running.name === "ask_secret") return "Waiting for you to save or decline above"
    return DOING[tierOf(running.name)]
  }
  const took = () => {
    const first = props.block.steps[0]?.time.created
    const last = props.block.steps.at(-1)?.time.completed
    return first && last ? last - first : 0
  }
  // Everything this reply used, its steps added up, for the usage panel.
  const usage = createMemo(() => {
    const total = { input: 0, output: 0, reasoning: 0, read: 0, write: 0, cost: 0, steps: 0 }
    for (const step of props.block.steps) {
      total.steps++
      total.cost += step.cost ?? 0
      if (!step.tokens) continue
      total.input += step.tokens.input
      total.output += step.tokens.output
      total.reasoning += step.tokens.reasoning
      total.read += step.tokens.cache.read
      total.write += step.tokens.cache.write
    }
    return total
  })
  const models = () => [...new Set(props.block.steps.map((step) => step.model?.id).filter(Boolean))].join(", ")
  const [showUsage, setShowUsage] = createSignal(false)
  const [asking, setAsking] = createSignal(false)
  const [note, setNote] = createSignal("")
  const rate = (rating: Rating["rating"] | null, withNote?: string) => {
    const step = props.block.steps.at(-1)
    if (!step) return
    void props.onRate({
      messageID: step.id,
      rating,
      note: withNote,
      model: models() || undefined,
      excerpt: text().replace(/\s+/g, " ").slice(0, 300),
    })
  }
  const byKey = createMemo(() => new Map(props.block.segments.map((segment) => [segment.key, segment])))
  const images = useContext(ImageResultsContext)
  // What each stretch of text is. Only the answer reads as the reply: text written on
  // the way (before it went on to do more) folds to one line, and text that repeats
  // the model's own reasoning (some models say their thinking out loud) is dropped.
  const roles = createMemo(() => {
    const segments = props.block.segments
    const thoughts = segments.flatMap((segment) =>
      segment.kind === "work"
        ? segment.parts.flatMap((part) => (part.type === "reasoning" && part.text ? [opening(part.text)] : []))
        : [],
    )
    const roles = new Map<string, "answer" | "aside" | "hidden">()
    // Text written while a picture is still being made ("I've started on it…") is
    // narration too, even before anything follows it.
    const done = images()
    let waiting = false
    segments.forEach((segment, index) => {
      if (segment.kind === "image") {
        const job = jobOf(segment.part)
        waiting = segment.part.state.status !== "error" && !(job && done.has(job))
        return
      }
      if (segment.kind === "picture") waiting = false
      if (segment.kind !== "text") return
      if (waiting) return void roles.set(segment.key, "aside")
      const text = withoutMarkers(segment.part.text).trim()
      const final = !segments.slice(index + 1).some((later) => later.kind !== "text")
      // The answer always shows, even when it repeats the thinking word for word (some
      // models answer with their last thought); only words on the way are dropped.
      if (!final && text && thoughts.some((thought) => thought && opening(text) === thought))
        return roles.set(segment.key, "hidden")
      roles.set(segment.key, final ? "answer" : "aside")
    })
    return roles
  })
  const failure = () => {
    const error = props.block.steps.findLast((step) => step.error)?.error
    return error && !isInterruption(error) ? (error.message ?? "The run failed") : undefined
  }
  // The daemon retries a failed model call on its own, for a long time. Say so, or a
  // model that is down looks exactly like one that is thinking.
  const retrying = () => {
    const step = props.block.steps.at(-1)
    return step?.retry && step.content.length === 0 ? step.retry : undefined
  }
  const empty = () => props.block.steps.every((step) => step.content.length === 0)
  const stopped = () => isInterruption(props.block.steps.at(-1)?.error)
  const text = () =>
    props.block.segments
      .filter((segment): segment is Extract<Segment, { kind: "text" }> => segment.kind === "text")
      .map((segment) => withoutMarkers(segment.part.text))
      .join("\n\n")
  const [copied, setCopied] = createSignal(false)
  const preview = useContext(PreviewContext)

  return (
    <div class="reply" data-ui="reply">
      <For each={keys()}>
        {(key) => {
          const segment = () => byKey().get(key)
          return (
            <Switch>
              <Match when={segment()?.kind === "text" && roles().get(key) === "answer"}>
                <Show when={withoutMarkers((segment() as Extract<Segment, { kind: "text" }>).part.text).trim()}>
                  <Markdown text={withoutMarkers((segment() as Extract<Segment, { kind: "text" }>).part.text)} />
                </Show>
              </Match>
              <Match when={segment()?.kind === "text" && roles().get(key) === "aside" && prefs.steps !== "answer"}>
                <Aside text={withoutMarkers((segment() as Extract<Segment, { kind: "text" }>).part.text)} />
              </Match>
              <Match when={segment()?.kind === "visual"}>
                <Visual
                  part={(segment() as Extract<Segment, { kind: "visual" }>).part}
                  base={props.base}
                  onPreview={preview}
                />
              </Match>
              <Match when={segment()?.kind === "image"}>
                <ImageRequest part={(segment() as Extract<Segment, { kind: "image" }>).part} />
              </Match>
              <Match when={segment()?.kind === "picture"}>
                <ChatImage jobID={(segment() as Extract<Segment, { kind: "picture" }>).jobID} />
              </Match>
              <Match when={segment()?.kind === "work"}>
                <WorkRun
                  parts={(segment() as Extract<Segment, { kind: "work" }>).parts}
                  live={props.live && key === keys().at(-1)}
                  home={props.home}
                  base={props.base}
                />
              </Match>
            </Switch>
          )
        }}
      </For>
      <Show when={props.live}>
        <Show
          when={retrying()}
          fallback={
            <div class="thinking">
              <span class="pulse" classList={{ waiting: props.waiting }} />
              {props.waiting ? "Waiting for your answer below" : doing()}
            </div>
          }
        >
          <div class="thinking retry">
            <span class="pulse waiting" />
            <span>
              {retrying()!.error?.message ?? "The model didn't answer."} Trying again (attempt {retrying()!.attempt}).
              Stop and pick another model if this keeps up.
            </span>
          </div>
        </Show>
      </Show>
      <Show when={failure()}>
        <div class="problem">
          <span>{failure()}</span>
          <Show when={props.onRetry}>
            {(retry) => (
              <button class="link" onClick={() => retry()()}>
                Try again
              </button>
            )}
          </Show>
        </div>
      </Show>
      <Show when={!props.live && !failure() && (stopped() || empty())}>
        <div class="note left">{empty() ? "Stopped before it answered" : "Stopped"}</div>
      </Show>
      <Show when={!props.live && changed().length}>
        <button class="turn-changes" title="See what this turn changed" onClick={props.onShowChanges}>
          <Icon name="file" size={13} />
          Edited {changed().length} {changed().length === 1 ? "file" : "files"}
          <span class="add">+{changed().reduce((sum, file) => sum + file.additions, 0)}</span>
          <span class="del">−{changed().reduce((sum, file) => sum + file.deletions, 0)}</span>
        </button>
      </Show>
      <Show when={!props.live}>
        <LearnedNotes
          items={learnedIn(props.block.steps, props.rating, props.journal, props.block.asks)}
          workRoot={props.workRoot}
          directory={props.base}
        />
      </Show>
      <Show when={!props.live && text().trim()}>
        <div class="reply-actions">
          <button
            class="ghost"
            title="Copy reply"
            onClick={() =>
              void navigator.clipboard.writeText(text()).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1400)
              })
            }
          >
            <Icon name={copied() ? "check" : "copy"} size={13} />
          </button>
          <button
            class="ghost"
            classList={{ on: props.rating?.rating === "up" }}
            title={props.rating?.rating === "up" ? "Remove your rating" : "Good reply"}
            aria-pressed={props.rating?.rating === "up"}
            onClick={() => {
              setAsking(false)
              rate(props.rating?.rating === "up" ? null : "up")
            }}
          >
            <Icon name="thumbup" size={13} />
          </button>
          <button
            class="ghost"
            classList={{ on: props.rating?.rating === "down" }}
            title={props.rating?.rating === "down" ? "Remove your rating" : "Bad reply"}
            aria-pressed={props.rating?.rating === "down"}
            onClick={() => {
              if (props.rating?.rating === "down") {
                setAsking(false)
                return rate(null)
              }
              rate("down")
              setNote("")
              setAsking(true)
            }}
          >
            <Icon name="thumbdown" size={13} />
          </button>
          <Show when={took() > 0 || usage().output > 0}>
            <button
              class="turn-stats"
              title="What this reply used"
              aria-expanded={showUsage()}
              onClick={() => setShowUsage(!showUsage())}
            >
              <Show when={took() > 0}>{duration(took())}</Show>
              <Show when={usage().input + usage().output > 0}>
                {took() > 0 ? " · " : ""}
                {compact(usage().input + usage().read + usage().output)} tokens
              </Show>
              <Show when={usage().cost > 0}> · {money(usage().cost)}</Show>
            </button>
          </Show>
        </div>
        <Show when={asking()}>
          <form
            class="rating-note"
            onSubmit={(event) => {
              event.preventDefault()
              rate("down", note().trim() || undefined)
              setAsking(false)
            }}
          >
            <input
              class="field"
              placeholder="What was wrong with it? (optional)"
              value={note()}
              onInput={(event) => setNote(event.currentTarget.value)}
              onKeyDown={(event) => event.key === "Escape" && setAsking(false)}
              ref={(element) => queueMicrotask(() => element.focus())}
            />
            <button class="button quiet" type="submit">
              Save
            </button>
          </form>
        </Show>
        <Show when={showUsage()}>
          <dl class="usage-panel">
            <dt>Read</dt>
            <dd>{usage().input.toLocaleString()} tokens</dd>
            <Show when={usage().read > 0}>
              <dt>From cache</dt>
              <dd>{usage().read.toLocaleString()} tokens</dd>
            </Show>
            <Show when={usage().write > 0}>
              <dt>Cached</dt>
              <dd>{usage().write.toLocaleString()} tokens</dd>
            </Show>
            <dt>Written</dt>
            <dd>{usage().output.toLocaleString()} tokens</dd>
            <Show when={usage().reasoning > 0}>
              <dt>Thinking</dt>
              <dd>{usage().reasoning.toLocaleString()} tokens</dd>
            </Show>
            <dt>Cost</dt>
            <dd>{usage().cost > 0 ? money(usage().cost) : "Nothing charged"}</dd>
            <dt>Model calls</dt>
            <dd>{usage().steps}</dd>
            <Show when={models()}>
              <dt>Model</dt>
              <dd>{models()}</dd>
            </Show>
            <Show when={took() > 0}>
              <dt>Time</dt>
              <dd>{duration(took())}</dd>
            </Show>
          </dl>
        </Show>
      </Show>
    </div>
  )
}

type RateInput = Omit<Rating, "at" | "rating" | "sessionID"> & { rating: Rating["rating"] | null }

// Dollars, with enough places that a fraction of a cent still shows.
const money = (value: number) =>
  value >= 1 ? `$${value.toFixed(2)}` : value >= 0.01 ? `$${value.toFixed(3)}` : value > 0 ? "<$0.01" : "$0"

// Risk tier is the colour system: what a step could do decides its dot.
type Tier = "read" | "write" | "run" | "net" | "think"
const TIERS: [Tier, RegExp][] = [
  ["write", /^(edit|write|patch|multiedit|apply_patch|todowrite|todo|save_skill|notebook)/i],
  ["run", /^(shell|bash|task|subagent|pty|terminal|exec)/i],
  ["net", /^(web|fetch|browser|mcp|http|search_web|websearch)/i],
]
export const tierOf = (name: string): Tier => TIERS.find(([, pattern]) => pattern.test(name))?.[0] ?? "read"

const DOING: Record<Tier, string> = {
  read: "Reading",
  write: "Editing files",
  run: "Running a command",
  net: "Looking online",
  think: "Thinking",
}

const TIER_WORDS: Record<Tier, [string, string]> = {
  read: ["read", "reads"],
  write: ["edit", "edits"],
  run: ["command", "commands"],
  net: ["web call", "web calls"],
  think: ["thought", "thoughts"],
}

// A step's name as a person would say it, in sentence case like the rest of the
// transcript ("Thought", "Read", "Ran command"), not the tool's own id.
const TOOL_LABEL: Record<string, string> = {
  read: "Read",
  write: "Wrote",
  edit: "Edited",
  multiedit: "Edited",
  apply_patch: "Edited",
  patch: "Edited",
  bash: "Ran command",
  shell: "Ran command",
  grep: "Searched files",
  glob: "Found files",
  list: "Listed folder",
  ls: "Listed folder",
  webfetch: "Opened page",
  web_fetch: "Opened page",
  websearch: "Searched the web",
  web_search: "Searched the web",
  http_request: "Called an API",
  question: "Asked you",
  skill: "Used skill",
  save_skill: "Saved skill",
  todowrite: "Updated plan",
  todoread: "Checked plan",
  task: "Handed off",
  memory: "Remembered",
  ask_secret: "Asked for a secret",
  notify: "Sent notification",
  show_visual: "Showed a visual",
  execute: "Ran a script",
  generate_image: "Made a picture",
  generate_video: "Made a video",
  lsp: "Checked code",
}
export function toolLabel(name: string) {
  const known = TOOL_LABEL[name] ?? TOOL_LABEL[name.split(/[._]/).at(-1) ?? ""]
  if (known) return known
  // An MCP tool ("github_create_issue") reads as its own words.
  const words = name.replace(/[_.-]+/g, " ").trim()
  return words ? words[0].toUpperCase() + words.slice(1) : name
}

// What a step did, in as few words as its input allows.
function summaryOf(part: ToolPart, home?: string, base?: string) {
  const input = part.state.input ?? {}
  const text = (value: unknown) => (typeof value === "string" ? value : undefined)
  const path = text(input.path) ?? text(input.filePath) ?? text(input.file)
  if (part.name === "memory" && text(input.text))
    return `${input.store === "user" ? "about you" : "notes"}: ${input.text}`
  if (part.name === "save_skill" && text(input.name)) return `skill: ${input.name}`
  if (part.name === "ask_secret" && text(input.name)) return `${input.name}: ${text(input.purpose) ?? ""}`
  if (text(input.command)) return text(input.command)!.split("\n")[0]
  if (text(input.pattern)) return path ? `${input.pattern}  in ${tidyPath(path, home, base)}` : text(input.pattern)!
  if (path) return tidyPath(path, home, base)
  if (text(input.url)) return text(input.url)!
  if (text(input.query)) return text(input.query)!
  if (text(input.description)) return text(input.description)!
  if (text(input.prompt)) return text(input.prompt)!.split("\n")[0]
  if (Array.isArray(input.questions)) return (input.questions[0] as { question?: string })?.question ?? ""
  if (text(input.name)) return text(input.name)!
  const first = Object.values(input).find((value) => typeof value === "string") as string | undefined
  return first?.split("\n")[0] ?? ""
}

function WorkRun(props: { parts: (ToolPart | ReasoningPart)[]; live: boolean; home?: string; base?: string }) {
  const [open, setOpen] = createSignal<boolean>()
  const [showAllLive, setShowAllLive] = createSignal(false)
  const tools = () => props.parts.filter((part): part is ToolPart => part.type === "tool")
  const thoughts = () =>
    props.parts.filter((part): part is ReasoningPart => part.type === "reasoning" && !!part.text?.trim())
  const visibleCount = () => tools().length + (prefs.showThinking ? thoughts().length : 0)
  // Fold completed runs with 2+ steps to one crisp summary bar so the conversation stays readable.
  const foldable = () => visibleCount() >= 2 && prefs.steps === "all"
  const expanded = () => open() ?? (props.live || !foldable() || prefs.steps !== "all")
  const counts = () => {
    const tally = new Map<Tier, number>()
    for (const tool of tools()) tally.set(tierOf(tool.name), (tally.get(tierOf(tool.name)) ?? 0) + 1)
    if (prefs.showThinking && thoughts().length > 0) tally.set("think", thoughts().length)
    return [...tally.entries()]
  }
  const took = () => {
    const times = props.parts.flatMap((part) => {
      const time = part.time as { created?: number; ran?: number; completed?: number } | undefined
      return [time?.created ?? time?.ran, time?.completed].filter((value): value is number => !!value)
    })
    return times.length > 1 ? Math.max(...times) - Math.min(...times) : 0
  }
  const failed = () => tools().filter((tool) => tool.state.status === "error").length
  // Settings → "Steps it shows".
  // A secret request is waiting on the person, so it always shows.
  const asking = (part: ToolPart | ReasoningPart) =>
    part.type === "tool" &&
    part.name === "ask_secret" &&
    (part.state.status === "running" || part.state.status === "pending")
  const hidden = () =>
    !props.parts.some(asking) &&
    (prefs.steps === "answer" || (prefs.steps === "problems" && !props.live && failed() === 0))
  const shown = () =>
    prefs.steps === "answer"
      ? props.parts.filter(asking)
      : prefs.steps === "problems" && !props.live
        ? props.parts.filter((part) => asking(part) || (part.type === "tool" && part.state.status === "error"))
        : props.parts
  const LIVE_TAIL = 4
  const liveTrimmed = () => props.live && !showAllLive() && shown().length > LIVE_TAIL
  const rendered = () => (liveTrimmed() ? shown().slice(-LIVE_TAIL) : shown())
  const skippedLive = () => (liveTrimmed() ? shown().length - LIVE_TAIL : 0)

  return (
    <Show
      when={
        !hidden() &&
        (tools().length > 0 || props.live || thoughts().length > 0)
      }
    >
      <div class="work" data-ui="work">
        <Show when={foldable() && !props.live}>
          <button class="work-summary" onClick={() => setOpen(!expanded())}>
            <Icon name={expanded() ? "chevron" : "right"} size={12} />
            <span class="work-count">
              {visibleCount()} {visibleCount() === 1 ? "step" : "steps"}
            </span>
            <For each={counts()}>
              {([tier, count]) => (
                <span class="work-tally">
                  <span class={`dot ${tier}`} />
                  {count} {TIER_WORDS[tier][count === 1 ? 0 : 1]}
                </span>
              )}
            </For>
            <Show when={failed()}>
              <span class="work-tally bad">{failed()} failed</span>
            </Show>
            <Show when={took() > 0}>
              <span class="work-time">{duration(took())}</span>
            </Show>
          </button>
        </Show>
        <Show when={expanded()}>
          <div class="work-lines">
            <Show when={skippedLive() > 0}>
              <button class="work-earlier" onClick={() => setShowAllLive(true)}>
                <Icon name="right" size={11} />
                <span>
                  Show {skippedLive()} earlier {skippedLive() === 1 ? "step" : "steps"}
                </span>
              </button>
            </Show>
            <For each={rendered()}>
              {(part) => (
                <Show when={part.type === "tool"} fallback={<Thought part={part as ReasoningPart} />}>
                  <ToolLine part={part as ToolPart} home={props.home} base={props.base} />
                </Show>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  )
}

function Thought(props: { part: ReasoningPart }) {
  const [open, setOpen] = createSignal(false)
  const took = () => {
    const time = props.part.time
    return time?.completed && time.created ? time.completed - time.created : 0
  }
  if (!prefs.showThinking) return null
  return (
    <Show when={props.part.text?.trim()}>
      <div class="line-wrap">
        <button class="line" onClick={() => setOpen(!open())}>
          <span class="dot think" />
          <span class="line-name">Thought</span>
          <span class="line-what">{open() ? "" : props.part.text.trim().split("\n")[0]}</span>
          <Show when={took() > 0}>
            <span class="line-time">{duration(took())}</span>
          </Show>
        </button>
        <Show when={open()}>
          <div class="line-detail prose">{props.part.text.trim()}</div>
        </Show>
      </div>
    </Show>
  )
}

// Files worth looking at once a step has written them.
const PREVIEWABLE = /\.(html?|svg|md|png|jpe?g|webp|gif|pdf)$/i

// The secure card for ask_secret, while the tool waits for an answer.
function SecretCard(props: { part: ToolPart }) {
  const input = () => (props.part.state.input ?? {}) as { name?: string; purpose?: string; where?: string }
  const [value, setValue] = createSignal("")
  const [state, setState] = createSignal<"asking" | "saving" | "done" | "declined">("asking")
  const [error, setError] = createSignal<string>()
  async function save() {
    if (!value() || !input().name) return
    setState("saving")
    try {
      await window.caimex.secrets.save(input().name!, value())
      setValue("")
      setState("done")
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      setState("asking")
    }
  }
  return (
    <div class="ask secret-card">
      <div class="ask-title">
        <Icon name="shield" size={14} />
        {input().purpose || "A secret is needed"}
      </div>
      <p class="secret-why">
        It is saved on {local("this Mac")} as <code>{input().name}</code> and never shown to the model or kept in the
        conversation.
        <Show when={input().where}>
          {" "}
          Find it at {input().where}.
        </Show>
      </p>
      <Show when={state() === "asking" || state() === "saving"} fallback={<p class="secret-why">{state() === "done" ? "Saved." : "Declined."}</p>}>
        <form
          class="secret-row"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <input
            class="field"
            type="password"
            autocomplete="off"
            spellcheck={false}
            placeholder={input().name}
            value={value()}
            onInput={(event) => setValue(event.currentTarget.value)}
          />
          <button class="button primary" type="submit" disabled={!value() || state() === "saving"}>
            Save securely
          </button>
          <button
            class="button quiet"
            type="button"
            onClick={() => {
              setState("declined")
              void window.caimex.secrets.decline(input().name ?? "")
            }}
          >
            Decline
          </button>
        </form>
      </Show>
      <Show when={error()}>
        <p class="lib-error">{error()}</p>
      </Show>
    </div>
  )
}

function ToolLine(props: { part: ToolPart; home?: string; base?: string }) {
  if (props.part.name === "ask_secret")
    return (
      <Show
        when={props.part.state.status === "running" || props.part.state.status === "pending"}
        fallback={<PlainToolLine {...props} />}
      >
        <SecretCard part={props.part} />
      </Show>
    )
  return <PlainToolLine {...props} />
}

function PlainToolLine(props: { part: ToolPart; home?: string; base?: string }) {
  const preview = useContext(PreviewContext)
  const [open, setOpen] = createSignal(false)
  // A design, image or document this step wrote, as an absolute path.
  const made = () => {
    if (props.part.state.status !== "completed" || tierOf(props.part.name) !== "write") return undefined
    const input = props.part.state.input ?? {}
    const path = [input.path, input.filePath, input.file].find((value): value is string => typeof value === "string")
    if (!path || !PREVIEWABLE.test(path)) return undefined
    return path.startsWith("/") ? path : props.base ? `${props.base}/${path}` : undefined
  }
  const status = () => props.part.state.status
  const took = () => {
    const time = props.part.time
    const start = time?.ran ?? time?.created
    return time?.completed && start ? time.completed - start : 0
  }
  const output = () => {
    const state = props.part.state
    if (state.status === "error") return state.error?.message ?? "Failed"
    return (state.content ?? [])
      .map((item) => item.text ?? "")
      .join("\n")
      .trim()
  }
  const input = () => {
    const value = props.part.state.input ?? {}
    if (typeof value.command === "string") return value.command
    // An edit reads best as what went out and what came in.
    if (typeof value.oldString === "string" && typeof value.newString === "string")
      return [
        ...value.oldString.split("\n").map((line: string) => `- ${line}`),
        ...value.newString.split("\n").map((line: string) => `+ ${line}`),
      ].join("\n")
    if (typeof value.content === "string") return value.content
    return JSON.stringify(value, null, 2)
  }
  const clip = (text: string) => (text.length > 6000 ? text.slice(0, 6000) + "\n… (cut short)" : text)
  const isDiff = () => typeof props.part.state.input?.oldString === "string"

  return (
    <div class="line-wrap" data-ui="tool-line">
      <button class="line" classList={{ failed: status() === "error" }} onClick={() => setOpen(!open())}>
        <span
          class={`dot ${tierOf(props.part.name)}`}
          classList={{ running: status() === "running" || status() === "pending" }}
        />
        <span class="line-name" title={props.part.name}>
          {toolLabel(props.part.name)}
        </span>
        <span class="line-what">{summaryOf(props.part, props.home, props.base)}</span>
        <Show when={made() && preview}>
          <span
            class="line-preview"
            role="button"
            title="Look at it in the side panel"
            onClick={(event) => {
              event.stopPropagation()
              preview!(made()!)
            }}
          >
            Preview
          </span>
        </Show>
        <span class="line-time">
          <Switch>
            <Match when={status() === "error"}>failed</Match>
            <Match when={status() === "running" || status() === "pending"}>running</Match>
            <Match when={took() > 0}>{duration(took())}</Match>
          </Switch>
        </span>
      </button>
      <Show when={open()}>
        <div class="line-detail">
          <pre classList={{ diff: isDiff() }}>
            <Show when={isDiff()} fallback={clip(input())}>
              <For each={clip(input()).split("\n")}>
                {(line) => (
                  <span classList={{ add: line.startsWith("+"), del: line.startsWith("-") }}>{line + "\n"}</span>
                )}
              </For>
            </Show>
          </pre>
          <Show when={output()}>
            <pre class="out" classList={{ bad: status() === "error" }}>
              {clip(output())}
            </pre>
          </Show>
        </div>
      </Show>
    </div>
  )
}
