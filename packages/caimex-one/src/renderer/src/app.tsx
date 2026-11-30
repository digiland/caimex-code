import { createEffect, createResource, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js"
import { createApi, type Agent, type Api, type Connection, type OwnAgent, type Session, type Theme } from "./api"
import { AgentEditorPage } from "./components/agents"
import { AgentStage, nameOf } from "./components/agents-page"
import { Composer } from "./components/composer"
import { AccessPicker, ModelPicker } from "./components/pickers"
import { Home } from "./components/home"
import { Settings, type Section } from "./components/settings"
import { SignInDialog, SignInScreen } from "./components/sign-in"
import { prefs } from "./prefs"
import { ImageStudio } from "./components/images"
import { Library, type LibraryTab } from "./components/library"
import { Palette } from "./components/palette"
import { Panel } from "./components/panel"
import { Sidebar } from "./components/sidebar"
import { Thread } from "./components/thread"
import { compact, money, tidyPath } from "./format"
import { Icon } from "./icons"
import { codeRoleLabel, roleLabel } from "./threads"
import { chooseAppearance } from "./themes"
import { createWorkspace, NEW, type Workspace } from "./workspace"
import { keys } from "./keys"

const SHORTCUTS: [string, string][] = [
  ["⌘N", "New chat, or new code thread in Code"],
  ["⌘K", "Go to a thread, or run a command"],
  ["⌘1 – ⌘9", "Open the first nine threads in the list"],
  ["⌘F", "Find in this thread"],
  ["⌘⇧M  ⌘⇧R  ⌘⇧A", "Pick the model, who does the work, or what it may do"],
  ["⌘B", "Show or hide the thread list"],
  ["⌘J", "Show or hide what it made, changes and files"],
  ["⌘L", "Connections, skills and memory"],
  ["⌘⇧V", "Voice: talk, or a live call"],
  ["⌘,", "Settings"],
  ["⌘/", "This list"],
  ["Return", "Send (or ⌘Return, in Settings). While it works: read at the next step"],
  ["⌘Return", "While it works: hold the message until it has finished"],
  ["⇧Return", "New line"],
  ["↑ ↓", "In the box: what you sent before"],
  ["⌘S", "In the box: set the draft aside, or bring it back"],
  ["⌥⌘↑ ⌥⌘↓", "Previous or next of your messages in the thread"],
  ["⌥Space", "Dictate: hold and talk, or press to start and again to finish"],
  ["Esc Esc", "Stop the thread"],
  ["/", "Ready-made tasks, and /goal"],
  ["@", "Point at a file in the thread's folder"],
]

function remembered<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function remember(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // keeps working for this run
  }
}

// The app is a window onto the background service. Until that answers there is nothing
// to show, so say what is happening and offer the one thing that can help.
export function App() {
  const [connection, { refetch }] = createResource<Connection>(() => window.caimex.connect())
  const [api, setApi] = createSignal<Api>()
  createEffect(() => {
    const value = connection.error ? undefined : connection.latest
    if (value?.ok && value.url !== api()?.url) setApi(() => createApi(value))
    else if (value?.ok && !api()) setApi(() => createApi(value))
  })
  const problem = () => {
    if (connection.error) return String(connection.error)
    const value = connection.latest
    return value && !value.ok ? value.error : undefined
  }
  return (
    <Show
      when={api()}
      fallback={
        <div class="boot drag">
          <Show when={problem()} fallback={<p>Starting Caimex…</p>}>
            <div class="boot-problem nodrag">
              <h2>Caimex couldn't start its background service</h2>
              <p>{problem()}</p>
              <button class="button primary" onClick={() => void refetch()}>
                Try again
              </button>
            </div>
          </Show>
        </div>
      }
    >
      <Shell api={api()!} reconnect={() => void refetch()} />
    </Show>
  )
}

function Shell(props: { api: Api; reconnect: () => void }) {
  const ws = createWorkspace(() => props.api, props.reconnect)
  // Signed out, and not "Not now": the welcome screen covers the window and carries the
  // sign-in itself; otherwise a sign-in shows as a dialog over the app.
  const gate = () => ws.signedIn() === false && !ws.signInSkipped()
  const [sidebarOpen, setSidebarOpen] = createSignal(remembered("one.sidebar", true))
  const [panelOpen, setPanelOpen] = createSignal(remembered("one.panel", false))
  const [paletteOpen, setPaletteOpen] = createSignal(false)
  const [settingsOpen, setSettingsOpen] = createSignal(false)
  // Settings can open on a page: the account chip asks for Account.
  const [settingsStart, setSettingsStart] = createSignal<Section>()
  const openSettings = (section?: Section) => {
    setSettingsStart(section)
    setSettingsOpen(true)
  }
  const [deleting, setDeleting] = createSignal<Session>()
  const [shortcutsOpen, setShortcutsOpen] = createSignal(false)
  const [libraryOpen, setLibraryOpenSignal] = createSignal(false)
  const [updateReady, setUpdateReady] = createSignal<{ version: string }>()
  const [libraryTab, setLibraryTab] = createSignal<LibraryTab>("artifacts")
  // The project the Library is on (its page, and the scope of its folder sections).
  const [libraryProject, setLibraryProject] = createSignal<string>()
  // The agent an automation is being made for, when Automations was opened from its profile.
  const [automationAgent, setAutomationAgent] = createSignal<{ id: string; at: number }>()
  const [agentEdit, setAgentEdit] = createSignal<{ agent?: OwnAgent; base?: Agent }>()
  // Light, dark or match macOS, reachable without opening Settings. Kept here so the
  // sidebar's button and Settings always show the same answer.
  const [theme, setTheme] = createSignal<Theme>("system")
  const setAppearance = (next: Theme) => {
    setTheme(next)
    void chooseAppearance(next)
  }
  // Agents are made and changed on the Agents page, never in a dialog.
  const editAgent = (start: { agent?: OwnAgent; base?: Agent }) => {
    ws.setTab("agents")
    setAgentEdit(start)
  }
  // With no section named, the Library opens on what needs the person, if anything does.
  const setLibraryOpen = (open: boolean, tab?: LibraryTab) => {
    // Automations is a screen of its own: asking for "the Library" never lands there.
    const last = libraryTab() === "scheduled" || (libraryTab() === "project" && !libraryProject()) ? "artifacts" : libraryTab()
    setLibraryTab(tab ?? (ws.waiting().size > 0 ? "approvals" : last))
    setAutomationAgent(undefined)
    setLibraryOpenSignal(open)
  }
  // A file to open in the side panel's Made tab, and where the image studio works.
  const [focus, setFocus] = createSignal<{ path: string; at: number }>()
  const [studio, setStudio] = createSignal<{ directory: string; start?: string }>()
  const preview = (path: string) => {
    setPanelOpen(true)
    setFocus({ path, at: Date.now() })
  }
  // From Artifacts: go to the thread that made it, with its Made panel already open.
  const openFromBrowse = (session: Session, path?: string) => {
    setLibraryOpen(false)
    ws.select(session.id)
    if (!path) return
    setPanelOpen(true)
    queueMicrotask(() => setFocus({ path, at: Date.now() }))
  }
  const openStudio = async (start?: string) => {
    const open = ws.current()
    const directory = open?.location.directory ?? (await ws.newQuietThread("Images"))
    if (directory) setStudio({ directory, start })
  }
  let lastEscape = 0
  // Text size is a preference (Settings → Appearance); applied once here at start.
  createEffect(() => {
    window.caimex.setZoom(prefs.zoom)
  })
  createEffect(() => remember("one.sidebar", sidebarOpen()))
  createEffect(() => remember("one.panel", panelOpen()))
  // A side chat opens in the side panel.
  createEffect(on(ws.sideAt, (at) => at && setPanelOpen(true), { defer: true }))

  onMount(() => {
    void window.caimex.theme.get().then(setTheme)
    onCleanup(window.caimex.theme.onChange(setTheme))
    void window.caimex.update.state().then((ready) => ready && setUpdateReady(ready))
    onCleanup(window.caimex.update.onReady(setUpdateReady))
  })

  onMount(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey
      if (event.key === "Escape") {
        if (ws.confirming()) return ws.confirm(undefined)
        if (ws.signInFlow()) return ws.closeSignIn()
        if (shortcutsOpen()) return setShortcutsOpen(false)
        if (studio()) return setStudio(undefined)
        if (libraryOpen()) return setLibraryOpen(false)
        if (settingsOpen()) return setSettingsOpen(false)
        if (paletteOpen() || deleting()) return
        const id = ws.selected()
        if (id === NEW || !ws.busy(id) || document.querySelector(".popover, .suggestions")) return
        // Esc is too easy to hit by accident to end a long run on one press.
        if (Date.now() - lastEscape < 1500) ws.stop(id)
        else ws.say("Press Esc again to stop")
        lastEscape = Date.now()
        return
      }
      if (!command) return
      const key = event.key.toLowerCase()
      // ⌘⇧M, ⌘⇧R, ⌘⇧A open the composer's model, role and access pickers.
      const picker = event.shiftKey && !event.altKey ? { m: "model", r: "role", a: "access" }[key] : undefined
      if (picker) {
        const found = [...document.querySelectorAll<HTMLElement>(`[data-ui=main] [data-picker=${picker}]`)].at(-1)
        if (found) {
          event.preventDefault()
          found.click()
        }
        return
      }
      if (key === "k") setPaletteOpen(!paletteOpen())
      else if (key === "n") ws.select(NEW)
      else if (key === "b") setSidebarOpen(!sidebarOpen())
      else if (key === "j") setPanelOpen(!panelOpen())
      else if (key === ",") openSettings()
      else if (key === "/") setShortcutsOpen(!shortcutsOpen())
      else if (key === "l") setLibraryOpen(!libraryOpen())
      else if (/^[1-9]$/.test(key) && !event.shiftKey && !event.altKey) {
        // In the order the list shows them, whichever list that is.
        const rows = document.querySelectorAll<HTMLElement>("[data-ui=sidebar] [data-ui=thread-row]")
        const row = rows[Number(key) - 1]
        if (!row) return
        row.click()
      } else return
      event.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  return (
    <div class="app" data-ui="app" classList={{ "no-sidebar": !sidebarOpen() }}>
      <div class="main-row">
        <Show when={sidebarOpen()}>
          <Sidebar
            ws={ws}
            theme={theme()}
            onTheme={setAppearance}
            onSettings={openSettings}
            onLibrary={(tab) => setLibraryOpen(true, tab)}
            libraryOpen={libraryOpen()}
            libraryTab={libraryTab()}
            onLeaveLibrary={() => setLibraryOpen(false)}
            onNewAgent={() => editAgent({})}
            onDelete={setDeleting}
            updateReady={updateReady()}
          />
        </Show>
        <main class="stage" data-ui="main">
          <Show
            when={!libraryOpen()}
            fallback={
              <Library
                api={props.api}
                directory={ws.current()?.location.directory ?? ws.places()?.chat}
                home={ws.places()?.home}
                models={ws.catalog().models}
                tab={libraryTab()}
                onTab={(tab) => {
                  setLibraryTab(tab)
                  setAutomationAgent(undefined)
                }}
                agent={automationAgent()}
                ws={ws}
                sidebarOpen={sidebarOpen()}
                onToggleSidebar={() => setSidebarOpen(true)}
                onOpen={(sessionID) => {
                  setLibraryOpen(false)
                  ws.select(sessionID)
                }}
                onOpenMade={openFromBrowse}
                project={libraryProject()}
                onProject={(directory, open) => {
                  setLibraryProject(directory)
                  if (open) setLibraryTab("project")
                }}
                onAutomations={() => setLibraryOpen(true, "scheduled")}
                onChanged={() => ws.refreshCatalog()}
                onClose={() => setLibraryOpen(false)}
              />
            }
          >
          <Show
            when={ws.tab() === "agents"}
            fallback={
              <>
                <Show
                  when={ws.current()}
                  fallback={
                    <>
                      <header class="thread-head drag" data-ui="thread-header">
                        <Show when={!sidebarOpen()}>
                          <button class="ghost nodrag" title={keys("Show threads (⌘B)")} onClick={() => setSidebarOpen(true)}>
                            <Icon name="sidebar" />
                          </button>
                        </Show>
                      </header>
                      <Home
                        ws={ws}
                        onImages={() => void openStudio()}
                        onConnections={() => setLibraryOpen(true, "connections")}
                        onApprovals={() => setLibraryOpen(true, "approvals")}
                        onMemory={() => setLibraryOpen(true, "memory")}
                      />
                    </>
                  }
                >
                  {(session) => (
                    <Thread
                      ws={ws}
                      session={session()}
                      panelOpen={panelOpen()}
                      onTogglePanel={() => setPanelOpen(!panelOpen())}
                      onShowChanges={() => setPanelOpen(true)}
                      onPreview={preview}
                      onImages={() => void openStudio()}
                      onEditImage={(path) => void openStudio(path)}
                      sidebarOpen={sidebarOpen()}
                      onToggleSidebar={() => setSidebarOpen(true)}
                      onAutomations={() => setLibraryOpen(true, "scheduled")}
                    />
                  )}
                </Show>
              </>
            }
          >
            <Show when={agentEdit()}>
              {(start) => (
                <AgentEditorPage
                  api={props.api}
                  models={ws.catalog().models}
                  start={start()}
                  onDone={(id) => {
                    setAgentEdit(undefined)
                    ws.refreshCatalog()
                    if (id) ws.focusAgent(id)
                  }}
                />
              )}
            </Show>
            <Show when={!agentEdit()}>
              <AgentStage
                ws={ws}
                onNew={() => editAgent({})}
                onEdit={(agent, base) => editAgent({ agent, base })}
                onAutomate={(id) => {
                  setLibraryOpen(true, "scheduled")
                  setAutomationAgent({ id, at: Date.now() })
                }}
                starter={(seed) => (
                  <Composer
                    draftKey={`agent-${ws.agentFocus()}`}
                    busy={ws.starting()}
                    placeholder={`Message ${nameOf(ws.agentFocus() ?? "build")}`}
                    seed={seed}
                    suggest={ws.suggest(() => ws.places()?.chat)}
                    onSend={(text, files) => ws.start(text, files)}
                    onStop={() => {}}
                    chips={
                      <>
                        <ModelPicker ws={ws} value={ws.newModel()} onPick={ws.preferModel} />
                        <AccessPicker ws={ws} value={ws.access()} onPick={ws.setAccess} />
                      </>
                    }
                  />
                )}
                conversation={(session) => (
                  <Thread
                    ws={ws}
                    session={session}
                    bare
                    panelOpen={panelOpen()}
                    onTogglePanel={() => setPanelOpen(!panelOpen())}
                    onShowChanges={() => setPanelOpen(true)}
                    onPreview={preview}
                    onImages={() => void openStudio()}
                    onEditImage={(path) => void openStudio(path)}
                    sidebarOpen={sidebarOpen()}
                    onToggleSidebar={() => setSidebarOpen(true)}
                  />
                )}
              />
            </Show>
          </Show>
          </Show>
        </main>
        <Show when={panelOpen() && !libraryOpen() && ws.current()}>
          {(session) => (
            <Panel
              ws={ws}
              api={props.api}
              session={session()}
              focus={focus()}
              onEditImage={(path) => void openStudio(path)}
              onClose={() => setPanelOpen(false)}
              sideThread={(copy) => (
                <Thread
                  ws={ws}
                  session={copy}
                  bare
                  side
                  panelOpen
                  onTogglePanel={() => {}}
                  onShowChanges={() => {}}
                  onPreview={preview}
                  onImages={() => void openStudio()}
                  onEditImage={(path) => void openStudio(path)}
                  sidebarOpen
                  onToggleSidebar={() => {}}
                />
              )}
            />
          )}
        </Show>
      </div>
      <StatusBar ws={ws} noThread={libraryOpen()} />

      <Show when={gate()}>
        <SignInScreen
          ws={ws}
          onConnections={() => {
            ws.skipSignIn()
            setLibraryOpen(true, "connections")
          }}
        />
      </Show>

      <Show when={ws.notice()}>
        <div class="toast" role="status">
          {ws.notice()!.text}
          <Show when={ws.notice()!.action}>
            {(action) => (
              <button
                class="link"
                onClick={() => {
                  action().run()
                  ws.dismissNotice()
                }}
              >
                {action().label}
              </button>
            )}
          </Show>
        </div>
      </Show>
      <Show when={paletteOpen()}>
        <Palette
          ws={ws}
          onClose={() => setPaletteOpen(false)}
          onSettings={() => openSettings()}
          onTogglePanel={() => setPanelOpen(!panelOpen())}
          onShortcuts={() => setShortcutsOpen(true)}
          onLibrary={() => setLibraryOpen(true)}
        />
      </Show>
      <Show when={settingsOpen()}>
        <Settings
          ws={ws}
          start={settingsStart()}
          onClose={() => setSettingsOpen(false)}
          onLibrary={(tab) => {
            setSettingsOpen(false)
            if (tab === "agents") {
              ws.setTab("agents")
              return ws.focusAgent(ws.agentFocus() ?? "build")
            }
            setLibraryOpen(true, tab)
          }}
        />
      </Show>
      <Show when={studio()}>
        {(open) => (
          <ImageStudio
            api={props.api}
            directory={open().directory}
            start={open().start}
            signedIn={ws.signedIn}
            version={ws.version}
            onSignIn={() => {
              setStudio(undefined)
              void ws.signIn()
            }}
            onUse={(path) => {
              const id = ws.current()?.id
              if (id) ws.seedComposer(id, `${path} `, true)
            }}
            onClose={() => {
              setStudio(undefined)
              // What was made shows up under Made.
              if (ws.current()) setPanelOpen(true)
            }}
          />
        )}
      </Show>
      <Show when={shortcutsOpen()}>
        <div class="overlay" onMouseDown={() => setShortcutsOpen(false)}>
          <div class="dialog shortcuts" onMouseDown={(event) => event.stopPropagation()}>
            <h2>Keyboard shortcuts</h2>
            <dl>
              <For each={SHORTCUTS}>
                {([combo, what]) => (
                  <>
                    <dt>{keys(what)}</dt>
                    <dd>
                      <kbd>{keys(combo)}</kbd>
                    </dd>
                  </>
                )}
              </For>
            </dl>
          </div>
        </div>
      </Show>
      <Show when={ws.signInFlow() && !gate()}>
        <SignInDialog ws={ws} onConnections={() => setLibraryOpen(true, "connections")} />
      </Show>
      <Show when={ws.confirming()}>
        {(ask) => (
          <div class="overlay" onMouseDown={() => ws.confirm(undefined)}>
            <div class="dialog confirm" onMouseDown={(event) => event.stopPropagation()}>
              <h2>{ask().title}</h2>
              <p>{ask().body}</p>
              <div class="dialog-actions">
                <button
                  class="button quiet"
                  ref={(element) => queueMicrotask(() => element.focus())}
                  onClick={() => ws.confirm(undefined)}
                >
                  Cancel
                </button>
                <button
                  class="button"
                  classList={{ danger: ask().danger, primary: !ask().danger }}
                  onClick={() => {
                    const run = ask().run
                    ws.confirm(undefined)
                    run()
                  }}
                >
                  {ask().action}
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>
      <Show when={deleting()}>
        {(session) => (
          <div class="overlay" onMouseDown={() => setDeleting(undefined)}>
            <div class="dialog confirm" onMouseDown={(event) => event.stopPropagation()}>
              <h2>Delete “{ws.threadTitle(session().id)}”?</h2>
              <p>The conversation is removed for good. Files it made stay where they are.</p>
              <div class="dialog-actions">
                <button
                  class="button quiet"
                  ref={(element) => queueMicrotask(() => element.focus())}
                  onClick={() => setDeleting(undefined)}
                >
                  Keep it
                </button>
                <button
                  class="button danger"
                  onClick={() => {
                    void ws.remove(session().id)
                    setDeleting(undefined)
                  }}
                >
                  Delete thread
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}

// The oldest service this app is built against: automations, and the tool names the chat
// shows pictures and videos for (generate_image, generate_video), arrived in 2.4.1. An
// older one still works for chat, so this warns rather than refusing to start.
const MIN_SERVICE = "2.4.1"
// Whether `version` is older than `than` (X.Y.Z); a build from source (0.0.0-…) never is.
function older(version: string | undefined, than: string) {
  if (!version || !/^\d+\.\d+\.\d+/.test(version) || version.startsWith("0.0.0")) return false
  const parts = (text: string) => text.split(/[.-]/).slice(0, 3).map(Number)
  const [a, b] = [parts(version), parts(than)]
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] < b[index]
  return false
}
const tooOld = (version: string | undefined) => older(version, MIN_SERVICE)

// The one place for numbers: how full the model's window is, what the thread has cost,
// and whether the service is there. Nothing in it needs acting on, so it stays small.
function StatusBar(props: { ws: Workspace; noThread?: boolean }) {
  const ws = props.ws
  // Only the thread on screen: the Agents start page and an agent's profile show none.
  const session = () => {
    const current = ws.current()
    if (props.noThread) return undefined
    if (ws.tab() === "agents" && (current?.agent ?? "build") !== ws.agentFocus()) return undefined
    return current
  }
  const working = () => ws.sessions.list.filter((item) => ws.busy(item.id) && !ws.waiting().has(item.id)).length
  // A newer Caimex than the running service, when the installed command line can get it.
  const [release, { refetch: recheckRelease }] = createResource(() =>
    window.caimex.serviceUpdate.check().catch(() => undefined),
  )
  {
    const timer = setInterval(() => void recheckRelease(), 6 * 60 * 60 * 1000)
    onCleanup(() => clearInterval(timer))
  }
  const newer = () => {
    const found = release.latest
    return found?.installed && found.latest && older(ws.version(), found.latest) ? found.latest : undefined
  }
  const [updating, setUpdating] = createSignal(false)
  function offerUpdate(version: string) {
    ws.confirm({
      title: `Update the Caimex service to ${version}?`,
      body: "This runs caimex upgrade, then restarts the service. Nothing is running now, so nothing is interrupted, and your threads stay. The command line and Caimex Code use the new version too.",
      action: "Update",
      run: () => {
        setUpdating(true)
        void window.caimex.serviceUpdate
          .run()
          .then(() => {
            ws.say(`The Caimex service is now ${version}`)
            ws.reconnect()
            void recheckRelease()
          })
          .catch((error: unknown) => ws.say(error instanceof Error ? error.message : String(error)))
          .finally(() => setUpdating(false))
      },
    })
  }
  return (
    <footer class="status">
      <span class="status-item" title={ws.online() === false ? "Reconnecting to the background service" : "Connected"}>
        <span class="dot" classList={{ read: ws.online() !== false, run: ws.online() === false }} />
        {ws.online() === false ? "Reconnecting" : `Caimex ${ws.version() ?? ""}`}
      </span>
      <Show when={newer()}>
        {(next) => (
          <button
            class="status-item status-action"
            classList={{ alert: tooOld(ws.version()) }}
            disabled={updating() || working() > 0}
            title={
              working() > 0
                ? "Finish or stop the work that's running first: updating restarts the service"
                : `Runs caimex upgrade, then restarts the service on ${next()}`
            }
            onClick={() => offerUpdate(next())}
          >
            {updating() ? "Updating the service…" : `Update service to ${next()}`}
          </button>
        )}
      </Show>
      <Show when={!newer() && tooOld(ws.version())}>
        <span
          class="status-item alert"
          title={`Some features (automations, images and videos in chat) need Caimex ${MIN_SERVICE} or later. Run \`caimex upgrade\` in a terminal, then restart Caimex One.`}
        >
          Update the Caimex service to {MIN_SERVICE}
        </span>
      </Show>
      <Show when={working() > 0}>
        <span class="status-item">{working()} working</span>
      </Show>
      <Show when={ws.waiting().size > 0}>
        <span class="status-item alert">{ws.waiting().size} waiting on you</span>
      </Show>
      <span class="spacer" />
      <Show when={session()}>
        {(current) => (
          <>
            <span class="status-item">
              {ws.kind(current()) === "code" ? codeRoleLabel(current().agent) : roleLabel(current().agent)}
            </span>
            <Show when={ws.kind(current()) !== "chat"}>
              <span class="status-item path" title={current().location.directory}>
                {tidyPath(current().location.directory, ws.places()?.home)}
              </span>
            </Show>
            <Show when={ws.context()}>
              {(context) => (
                <span
                  class="status-item"
                  title={`${compact(context().used)} tokens in the model's window${
                    context().limit ? ` of ${compact(context().limit!)}` : ""
                  }`}
                >
                  <Show when={context().fraction !== undefined}>
                    <span class="gauge" classList={{ full: context().fraction! > 0.8 }}>
                      <span style={{ width: `${Math.round(context().fraction! * 100)}%` }} />
                    </span>
                  </Show>
                  {context().fraction !== undefined
                    ? `${Math.round(context().fraction! * 100)}% of window`
                    : `${compact(context().used)} tokens`}
                </span>
              )}
            </Show>
            <span class="status-item" title="What this thread has cost so far">
              {money(current().cost)}
            </span>
          </>
        )}
      </Show>
    </footer>
  )
}
