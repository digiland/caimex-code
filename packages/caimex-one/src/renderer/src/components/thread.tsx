import { createEffect, createResource, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js"
import type { Session } from "../api"
import { folderName, tidyPath } from "../format"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { Composer } from "./composer"
import { FindBar } from "./find"
import { Menu } from "./menu"
import { GoalBar } from "./goal-bar"
import { AccessPicker, CodeModePicker, ModelPicker } from "./pickers"
import { PermissionCard, QuestionCard } from "./requests"
import { Transcript } from "./transcript"
import { describeTrigger } from "./scheduled"
import { TurnRail } from "./turns"
import { VoiceBar } from "./voice"
import { isAssistant, isUser } from "../api"
import { prefs } from "../prefs"
import { continuationRound } from "../goals"
import { keys, local } from "../keys"

export function Thread(props: {
  // Opens the Automations screen (an automation's thread links back to it).
  onAutomations?: () => void
  ws: Workspace
  session: Session
  panelOpen: boolean
  onTogglePanel: () => void
  onShowChanges: () => void
  onPreview: (path: string) => void
  onImages: () => void
  // Open a picture in the image studio, to change it.
  onEditImage?: (path: string) => void
  // Inside the Agents page: the page shows the agent and its header, and the agent is
  // fixed, so the thread's own header and role picker step aside.
  bare?: boolean
  // Shown in the side panel as a side chat: compact, and leaves the keys to the main thread.
  side?: boolean
  onToggleSidebar: () => void
  sidebarOpen: boolean
}) {
  const ws = props.ws
  const id = () => props.session.id
  const conversation = () => ws.conversations.state[id()]
  const busy = () => ws.busy(id())
  const kind = () => ws.kind(props.session)
  const home = () => ws.places()?.home
  const [renaming, setRenaming] = createSignal(false)
  const [voice, setVoice] = createSignal(false)
  const [finding, setFinding] = createSignal(false)
  // A passage selected in a reply, and where to offer quoting it.
  const [quote, setQuote] = createSignal<{ text: string; x: number; y: number }>()
  const pickQuote = () => {
    const selection = window.getSelection()
    const text = selection?.toString().trim() ?? ""
    if (!selection || !text || selection.rangeCount === 0) return setQuote(undefined)
    const range = selection.getRangeAt(0)
    const inReply = (range.commonAncestorContainer as Element).parentElement?.closest?.(".reply, .user") ??
      (range.commonAncestorContainer as Element).closest?.(".reply, .user")
    if (!inReply || !scroller.contains(inReply)) return setQuote(undefined)
    const box = range.getBoundingClientRect()
    const frame = scroller.parentElement!.getBoundingClientRect()
    // Kept on screen even when the selection runs past the top of the view.
    const x = Math.min(Math.max(box.left + box.width / 2 - frame.left, 90), frame.width - 90)
    const y = Math.max(box.top - frame.top, 92)
    setQuote({ text: text.slice(0, 4000), x, y })
  }
  const useQuote = () => {
    const picked = quote()
    if (!picked) return
    const quoted = picked.text
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")
    ws.seedComposer(id(), `${quoted}\n\n`, true)
    window.getSelection()?.removeAllRanges()
    setQuote(undefined)
  }
  // Voice belongs to the thread it was opened in.
  createEffect(
    on(
      id,
      () => {
        setVoice(false)
        setFinding(false)
      },
      { defer: true },
    ),
  )
  onMount(() => {
    if (props.side) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "v") {
        event.preventDefault()
        setVoice(!voice())
      }
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault()
        if (finding()) document.querySelector<HTMLInputElement>(".find-bar input")?.select()
        else setFinding(true)
      }
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })
  let scroller!: HTMLDivElement
  // Follow the reply as it grows, unless the person has scrolled up to read.
  let pinned = true

  const toBottom = () => {
    scroller.scrollTop = scroller.scrollHeight
  }
  onMount(() => {
    const observer = new ResizeObserver(() => {
      if (pinned) toBottom()
    })
    observer.observe(scroller.firstElementChild!)
    onCleanup(() => observer.disconnect())
  })
  createEffect(
    on(id, () => {
      pinned = true
      queueMicrotask(toBottom)
    }),
  )

  async function moveTo() {
    const directory = await window.caimex.pickFolder()
    if (directory) void ws.move(id(), directory)
  }

  return (
    <div class="thread" classList={{ "side-thread": props.side }}>
      <header class="thread-head drag" data-ui="thread-header" classList={{ hidden: props.bare }}>
        <Show when={!props.sidebarOpen}>
          <button class="ghost nodrag" title={keys("Show threads (⌘B)")} onClick={props.onToggleSidebar}>
            <Icon name="sidebar" />
          </button>
        </Show>
        <div class="thread-title nodrag">
          <Show
            when={!renaming()}
            fallback={
              <input
                class="title-input"
                value={ws.threadTitle(id())}
                ref={(element) => queueMicrotask(() => element.select())}
                onBlur={(event) => {
                  setRenaming(false)
                  const title = event.currentTarget.value.trim()
                  if (title && title !== ws.threadTitle(id())) void ws.rename(id(), title)
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur()
                  if (event.key === "Escape") setRenaming(false)
                }}
              />
            }
          >
            <button class="title-button" title="Double-click to rename" onDblClick={() => setRenaming(true)}>
              {ws.threadTitle(id())}
            </button>
          </Show>
        </div>
        <div class="thread-tools nodrag">
          <Menu
            class="chip quiet"
            align="right"
            title={tidyPath(props.session.location.directory, home())}
            items={[
              { id: "reveal", label: local("Show in Finder"), detail: tidyPath(props.session.location.directory, home()) },
              {
                id: "move",
                label: kind() === "chat" ? "Move into a project…" : "Move to another project…",
                detail: "It keeps the conversation and carries on there",
              },
            ]}
            onPick={(action) => {
              if (action === "reveal") void window.caimex.reveal(props.session.location.directory)
              if (action === "move") void moveTo()
            }}
          >
            <Icon name="folder" size={14} />
            <span class="truncate">
              {kind() === "chat" ? "Chat folder" : folderName(props.session.location.directory)}
            </span>
          </Menu>
          <button class="ghost" title="Image studio" onClick={props.onImages}>
            <Icon name="image" />
          </button>
          <button
            class="ghost"
            classList={{ on: props.panelOpen }}
            title={keys("What it made, changes and files (⌘J)")}
            onClick={props.onTogglePanel}
          >
            <Icon name="panel" />
          </button>
          <Menu
            class="ghost"
            align="right"
            title="More"
            items={[
              { id: "rename", label: "Rename" },
              { id: "fork", label: "Duplicate thread" },
              { id: "compact", label: "Summarize to free up room", detail: "For when a long thread runs out of space" },
              { id: "markdown", label: "Copy thread as Markdown" },
              { id: "archive", label: "Archive thread" },
              { id: "copy", label: "Copy thread ID" },
            ]}
            onPick={(action) => {
              if (action === "rename") setRenaming(true)
              if (action === "fork") void ws.fork(id())
              if (action === "compact") ws.compact(id())
              if (action === "markdown") ws.copyMarkdown(id())
              if (action === "archive") void ws.archive(id())
              if (action === "copy") void navigator.clipboard.writeText(id())
            }}
          >
            <Icon name="more" />
          </Menu>
        </div>
      </header>

      <Show when={finding()}>
        <FindBar
          root={() => scroller?.querySelector<HTMLElement>("[data-ui=transcript]") ?? undefined}
          onJump={() => (pinned = false)}
          onClose={() => setFinding(false)}
        />
      </Show>
      <Show when={quote()}>
        {(picked) => (
          <button
            class="quote-button"
            style={{ left: `${picked().x}px`, top: `${picked().y}px` }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={useQuote}
          >
            <Icon name="chat" size={13} />
            Quote in reply
          </button>
        )}
      </Show>
      <TurnRail
        scroller={() => scroller}
        turns={(conversation()?.messages ?? [])
          .filter(isUser)
          .filter((message) => continuationRound(message.text) === undefined)
          .map((message) => ({ id: message.id, text: message.text }))}
      />
      <div
        class="scroller"
        ref={scroller}
        onMouseUp={() => setTimeout(pickQuote)}
        onKeyUp={(event) => event.shiftKey && pickQuote()}
        onScroll={() => {
          setQuote(undefined)
          pinned = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
        }}
      >
        <div class="column">
          <Switch>
            <Match when={!conversation() || conversation()!.status === "loading"}>
              <p class="quiet-note">Loading…</p>
            </Match>
            <Match when={conversation()!.status === "error"}>
              <div class="problem">
                <span>{conversation()!.error}</span>
                <button
                  class="link"
                  onClick={() =>
                    void ws.conversations.load(id(), { force: true, directory: props.session.location.directory })
                  }
                >
                  Try again
                </button>
              </div>
            </Match>
            <Match when={conversation()!.status === "ready"}>
              <Show when={conversation()!.hasMore}>
                <p class="quiet-note">Showing the most recent part of a long thread.</p>
              </Show>
              <Transcript
                onEditImage={props.onEditImage}
                keepImagesIn={kind() === "chat" ? props.session.location.directory : undefined}
                workRoot={ws.places()?.work}
                sessionID={id()}
                conversation={conversation()!}
                busy={busy()}
                waiting={conversation()!.permissions.length + conversation()!.questions.length > 0}
                home={home()}
                base={props.session.location.directory}
                onFork={(messageID) => void ws.fork(id(), messageID)}
                onEdit={(messageID, text, files) => void ws.editFrom(id(), messageID, text, files)}
                canRestoreFiles
                onRetry={() => ws.retry(id())}
                turnChanges={(turnID) => ws.turnChanges(id(), turnID)}
                onShowChanges={props.onShowChanges}
                onPreview={props.onPreview}
              />
              <Show when={conversation()!.messages.length === 0 && !busy()}>
                <QuietThread ws={ws} sessionID={id()} onAutomations={props.onAutomations} />
              </Show>
            </Match>
          </Switch>
        </div>
      </div>

      <div class="dock">
        <div class="column">
          <Show when={ws.goals[id()]}>
            {(goal) => (
              <GoalBar
                goal={goal()}
                onPause={() => ws.pauseGoal(id())}
                onResume={() => ws.resumeGoal(id())}
                onClear={() => ws.clearGoal(id())}
                onEdit={(objective) => ws.setGoal(id(), objective)}
              />
            )}
          </Show>
          <Show when={conversation()?.held.length}>
            <div class="held">
              <For each={conversation()!.held}>
                {(item) => (
                  <div class="held-item">
                    <span class="held-when">{item.delivery === "steer" ? "Next step" : "After this run"}</span>
                    <span class="held-text">{item.text}</span>
                    <button
                      class="ghost"
                      title={
                        item.delivery === "steer"
                          ? "Hold it until the run has finished"
                          : "Have it read at the next step instead"
                      }
                      onClick={() => ws.deliverHeld(id(), item.id, item.delivery === "steer" ? "queue" : "steer")}
                    >
                      {item.delivery === "steer" ? "Hold" : "Send now"}
                    </button>
                    <button class="ghost" title="Take it back" onClick={() => ws.cancelHeld(id(), item.id)}>
                      <Icon name="close" size={12} />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <For each={conversation()?.permissions ?? []}>
            {(request) => (
              <PermissionCard
                request={request}
                home={home()}
                onDecide={(decision) => ws.decide(id(), request.id, decision)}
              />
            )}
          </For>
          <For each={conversation()?.questions ?? []}>
            {(request) => (
              <QuestionCard
                request={request}
                onAnswer={(answers) => ws.answer(id(), request.id, answers)}
                onDismiss={() => ws.dismiss(id(), request.id)}
              />
            )}
          </For>
          <Show when={voice()}>
            <VoiceBar
              api={ws.api()}
              sessionID={id()}
              directory={props.session.location.directory}
              title={ws.threadTitle(id())}
              voice={prefs.voice}
              context={() =>
                (conversation()?.messages ?? [])
                  .slice(-12)
                  .map((message) =>
                    isUser(message)
                      ? `Person: ${message.text}`
                      : isAssistant(message)
                        ? `You: ${message.content
                            .map((part) => (part.type === "text" ? part.text : ""))
                            .join(" ")
                            .trim()}`
                        : "",
                  )
                  .filter((line) => line.length > 6)
                  .join("\n")
                  .slice(-6000)
              }
              onClose={() => setVoice(false)}
              onSaved={(path) => props.onPreview(path)}
            />
          </Show>
          <Composer
            draftKey={id()}
            seed={ws.seed()?.id === id() ? ws.seed() : undefined}
            grab={!props.side}
            autofocus={!props.side}
            busy={busy()}
            placeholder={busy() ? "Add something while it works" : "Reply, or ask for the next thing"}
            suggest={ws.suggest(() => props.session.location.directory)}
            onSend={(text, files, later) => ws.send(id(), text, files, later)}
            onStop={() => ws.stop(id())}
            chips={
              <>
                <button
                  class="chip icon"
                  classList={{ on: voice() }}
                  title={voice() ? "Close voice" : keys("Talk it through out loud, or start a live call (⌘⇧V)")}
                  onClick={() => setVoice(!voice())}
                >
                  <Icon name="waves" size={15} />
                </button>
                <Show when={!props.bare && kind() === "code"}>
                  <CodeModePicker
                    value={props.session.agent}
                    onPick={(agent) => void ws.setThreadRole(id(), agent)}
                  />
                </Show>
                <ModelPicker
                  ws={ws}
                  value={props.session.model}
                  onPick={(model) => void ws.setThreadModel(id(), model)}
                />
                <AccessPicker
                  ws={ws}
                  value={ws.accessOf(id())}
                  onPick={(access) => void ws.setThreadAccess(id(), access)}
                />
              </>
            }
          />
        </div>
      </div>
    </div>
  )
}

// A thread with nothing in it yet. If automations post here, say which and when, so a
// scheduled job's thread doesn't look broken before its first run.
function QuietThread(props: { ws: Workspace; sessionID: string; onAutomations?: () => void }) {
  const [jobs] = createResource(
    () => props.sessionID,
    (id) =>
      props.ws
        .api()
        .automations(id)
        .catch(() => []),
  )
  const live = () => (jobs.latest ?? []).filter((job) => job.status !== "done")
  return (
    <div class="quiet-thread">
      <Show when={live().length} fallback={<p>Nothing here yet. Write below to start.</p>}>
        <p>
          {live().length === 1 ? "An automation posts here" : `${live().length} automations post here`}. Nothing has
          arrived yet.
        </p>
        <ul>
          <For each={live()}>
            {(job) => (
              <li>
                <strong>{job.name}</strong> · {describeTrigger(job.trigger)}
                {job.status === "paused" ? " · paused" : ""}
              </li>
            )}
          </For>
        </ul>
        <Show when={props.onAutomations}>
          {(open) => (
            <button class="button quiet" onClick={() => open()()}>
              Open Automations
            </button>
          )}
        </Show>
      </Show>
    </div>
  )
}
