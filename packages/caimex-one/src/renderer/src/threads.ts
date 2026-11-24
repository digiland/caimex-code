import type { Agent, Places, Session } from "./api"
import { lookOf, nameFromID } from "./looks"

// Two kinds of thread, one per tab. Chat is for everything that isn't a codebase:
// questions, research, writing, images, designs, errands on this computer. It is
// just as able as Code (same tools, same agent); each chat gets a folder of its own
// so whatever it makes has somewhere to go. Code is work inside an existing project.
// A chat can be moved into a project and becomes a code thread.
export type Kind = "chat" | "code"

export const KINDS: { id: Kind; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "code", label: "Code" },
]

const ROLES: Record<string, { label: string; hint: string }> = {
  build: { label: "Assistant", hint: "Answers, then does the work: searches, runs commands, makes files" },
  plan: { label: "Planner", hint: "Reads and thinks a job through without changing anything" },
  research: { label: "Researcher", hint: "Searches the web, cross-checks sources, writes cited reports" },
  analyst: { label: "Analyst", hint: "Works through spreadsheets, exports and logs with scripts" },
  writer: { label: "Writer", hint: "Drafts emails, memos, proposals and summaries" },
  ops: { label: "Ops", hint: "Reads logs and alarms, finds what went wrong, writes it up" },
}

export const DEFAULT_ROLE = "build"

export function roleLabel(id: string | undefined) {
  if (!id) return ROLES[DEFAULT_ROLE].label
  if (ROLES[id]) return ROLES[id].label
  return lookOf(id).name ?? nameFromID(id)
}

export function codeRoleLabel(id: string | undefined) {
  if (!id || id === "build") return "Build"
  if (id === "plan") return "Plan"
  return roleLabel(id)
}

export const isBuiltInRole = (id: string) => id in ROLES

export function roleHint(agent: Agent) {
  return ROLES[agent.id]?.hint ?? agent.description ?? ""
}

// Roles a person can pick: the daemon's primary agents, minus its internal ones.
export function pickableRoles(agents: Agent[]) {
  const order = Object.keys(ROLES)
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  return agents.filter((agent) => agent.mode === "primary" && !agent.hidden).sort((a, b) => rank(a.id) - rank(b.id))
}

export const inside = (path: string, root: string) => path === root || path.startsWith(root + "/")

// A thread is a code thread when it works in a folder the person brought (a project);
// anywhere the app made for it, or their home folder, is chat.
export function kindOf(session: Pick<Session, "location">, places: Places | undefined): Kind {
  const directory = session.location.directory
  if (!places) return "chat"
  if (directory === places.home) return "chat"
  if (inside(directory, places.chat) || inside(directory, places.work)) return "chat"
  return "code"
}

// Sessions nobody has titled yet are named after their creation timestamp, or not at all.
export function untitled(session: Session) {
  return !session.title || session.title.startsWith("New session - ")
}
