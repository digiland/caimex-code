import type { PermissionRule, Session } from "./api"

// How much a thread may do without asking. Each role already has its own rules (the
// Assistant acts freely, the work roles ask before running commands); these sit on top
// of them for one thread, and "standard" removes them again.
export type Access = "ask" | "standard" | "full"

export const ACCESS: { id: Access; label: string; detail: string }[] = [
  { id: "ask", label: "Ask first", detail: "Reads freely; asks before editing, running commands or going online" },
  { id: "standard", label: "Normal access", detail: "Whatever this role normally does without asking" },
  { id: "full", label: "Full access", detail: "Never asks. Edits, commands and secrets files included" },
]

// Later rules win, so each list opens with its blanket rule and narrows from there.
const RULES: Record<Access, PermissionRule[]> = {
  ask: [
    { action: "*", resource: "*", effect: "ask" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "grep", resource: "*", effect: "allow" },
    { action: "glob", resource: "*", effect: "allow" },
    { action: "question", resource: "*", effect: "allow" },
    { action: "todowrite", resource: "*", effect: "allow" },
    { action: "skill", resource: "*", effect: "allow" },
    // Showing a visual or changing the app's colours touches nothing of theirs.
    { action: "show_visual", resource: "*", effect: "allow" },
    { action: "app_theme", resource: "*", effect: "allow" },
    // Asking for a key through the secure card is safer than having it pasted in.
    { action: "ask_secret", resource: "*", effect: "allow" },
  ],
  standard: [],
  full: [{ action: "*", resource: "*", effect: "allow" }],
}

export const rulesFor = (access: Access) => RULES[access]

export function accessOf(session: Pick<Session, "permissions"> | undefined): Access {
  const first = session?.permissions?.[0]
  if (first?.action !== "*" || first.resource !== "*") return "standard"
  if (first.effect === "ask") return "ask"
  return first.effect === "allow" && session!.permissions!.length === 1 ? "full" : "standard"
}

export const accessLabel = (access: Access) => ACCESS.find((item) => item.id === access)!.label
