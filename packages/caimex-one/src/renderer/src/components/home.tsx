import { createSignal, For, Match, Show, Switch } from "solid-js"
import { folderName, tidyPath } from "../format"
import { Icon, type IconName } from "../icons"
import { roleLabel, pickableRoles } from "../threads"
import type { Workspace } from "../workspace"
import { Avatar } from "./agents-page"
import { Composer } from "./composer"
import { AccessPicker, ModelPicker, ProjectPicker, RolePicker } from "./pickers"
import { local } from "../keys"

type Starter = { say: string; text: string; role: string; icon: IconName }

// Things people actually ask a general assistant for. Each one sets up who does it, so
// the first click teaches what the chip under the box is for.
const CHAT_STARTERS: Starter[] = [
  { say: "Research something and write it up with sources", text: "Research ", role: "research", icon: "search" },
  { say: "Make an image", text: "Make an image of ", role: "build", icon: "image" },
  { say: "Design a poster, slide or social post", text: "Design ", role: "build", icon: "brush" },
  { say: "Draft an email, memo or proposal", text: "Draft ", role: "writer", icon: "work" },
  { say: "Make sense of a spreadsheet or an export", text: "Analyse ", role: "analyst", icon: "chat" },
  { say: local("Sort something out on this Mac"), text: "", role: "build", icon: "code" },
]

const CODE_STARTERS: Starter[] = [
  {
    say: "Explain how this project fits together",
    text: "Explain how this project is put together: ",
    role: "plan",
    icon: "search",
  },
  { say: "Fix a bug", text: "Fix this bug: ", role: "build", icon: "code" },
  { say: "Build a feature", text: "Add ", role: "build", icon: "plus" },
  { say: "Review my uncommitted changes", text: "/review", role: "build", icon: "check" },
]

function greeting() {
  const hour = new Date().getHours()
  if (hour < 5) return "Still up. What do you need?"
  if (hour < 12) return "Morning. What do you need?"
  if (hour < 18) return "What do you need?"
  return "Evening. What do you need?"
}

export function Home(props: { ws: Workspace; onImages: () => void; onAgents: () => void; onConnections: () => void }) {
  const ws = props.ws
  const [seed, setSeed] = createSignal<{ text: string; at: number }>()
  const code = () => ws.tab() === "code"

  async function use(starter: Starter) {
    // Making a picture is better done in the studio than described in chat.
    if (starter.icon === "image") return props.onImages()
    if (code() && !ws.project() && !(await ws.pickProject())) return
    // A starter names the role that does it. A service without the work plugin has no
    // Researcher/Writer/Analyst, and sending to a missing agent fails, so the text goes
    // to whoever is selected instead.
    const available = pickableRoles(ws.catalog().agents).map((agent) => agent.id)
    ws.setRole(available.includes(starter.role) ? starter.role : "build")
    setSeed({ text: starter.text, at: Date.now() })
  }

  return (
    <div class="home" data-ui="home">
      <div class="home-inner">
        <h1>
          {code()
            ? ws.project()
              ? `What should change in ${folderName(ws.project()!)}?`
              : "Which project?"
            : greeting()}
        </h1>
        <Show when={code() && !ws.project()}>
          <div class="projects">
            <For each={ws.recentFolders().slice(0, 6)}>
              {(directory) => (
                <button class="project" onClick={() => ws.chooseProject(directory)}>
                  <Icon name="folder" size={15} />
                  <span class="project-name">{folderName(directory)}</span>
                  <span class="project-path">{tidyPath(directory, ws.places()?.home)}</span>
                </button>
              )}
            </For>
            <button class="project open" onClick={() => void ws.pickProject()}>
              <Icon name="plus" size={15} />
              <span class="project-name">Open a project…</span>
            </button>
          </div>
        </Show>
        <Composer
          draftKey={`new-${ws.tab()}`}
          busy={ws.starting()}
          placeholder={
            code()
              ? "Describe the change, or ask about the code"
              : "Ask anything, or hand over a task: research, images, designs, files"
          }
          seed={seed()}
          suggest={ws.suggest(() => (code() ? ws.project() : ws.places()?.chat))}
          onSend={(text, files) => ws.start(text, files)}
          onStop={() => {}}
          chips={
            <>
              <Show when={code()}>
                <ProjectPicker ws={ws} />
              </Show>
              <RolePicker ws={ws} value={ws.role()} onPick={ws.setRole} />
              <ModelPicker ws={ws} value={ws.newModel()} onPick={ws.preferModel} />
              <AccessPicker ws={ws} value={ws.access()} onPick={ws.setAccess} />
            </>
          }
        />
        <Show when={ws.signedIn() === false}>
          <div class="welcome">
            <div class="welcome-text">
              <h2>Sign in to start</h2>
              <p>
                Caimex One works through your Caimex account: its models, web search and voice. Your chats, files and
                agents stay on {local("this Mac")}.
              </p>
            </div>
            <div class="welcome-actions">
              <button class="button primary" onClick={() => void ws.signIn()}>
                Sign in to Caimex
              </button>
              <button class="button quiet" onClick={props.onConnections}>
                Use another account
              </button>
            </div>
          </div>
        </Show>
        <Show when={!code() && ws.ownAgents().length}>
          <div class="agent-strip">
            <For each={ws.ownAgents()}>
              {(agent) => (
                <button
                  class="agent-chip"
                  classList={{ current: ws.role() === agent.id }}
                  title={agent.description}
                  style={{ "--agent": agent.color ?? "var(--line)" }}
                  onClick={() => ws.setRole(ws.role() === agent.id ? "build" : agent.id)}
                >
                  <Avatar id={agent.id} color={agent.color} size={20} />
                  {roleLabel(agent.id)}
                </button>
              )}
            </For>
            <button class="agent-chip add" onClick={props.onAgents}>
              <Icon name="plus" size={12} />
              New agent
            </button>
          </div>
        </Show>
        <ul class="starters">
          <For each={code() ? CODE_STARTERS : CHAT_STARTERS}>
            {(starter) => (
              <li>
                <button onClick={() => void use(starter)}>
                  <Icon name={starter.icon} size={14} />
                  {starter.say}
                </button>
              </li>
            )}
          </For>
        </ul>
        <p class="home-hint">
          <Switch>
            <Match when={code()}>
              <kbd>@</kbd> points at a file, <kbd>/</kbd> runs a project command, <kbd>/goal</kbd> keeps it working
              until something is done.
            </Match>
            <Match when={true}>
              Every chat gets its own folder, so it can make files. <kbd>/</kbd> for ready-made tasks, <kbd>/goal</kbd>{" "}
              keeps it working until something is done. Paste or drop images.
            </Match>
          </Switch>
        </p>
      </div>
    </div>
  )
}
