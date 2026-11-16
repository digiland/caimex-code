import type { PermissionRule } from "./api"
import { lookOf } from "./looks"

// Every agent gets a face: the person's own pick for their agents, a fixed one for the
// built-in roles, and a colour that stays the same wherever it appears.
const BUILT_IN: Record<string, { emoji: string; color: string }> = {
  build: { emoji: "🤖", color: "#7fa5ca" },
  plan: { emoji: "🧭", color: "#a18cd1" },
  research: { emoji: "🔎", color: "#8fb08a" },
  analyst: { emoji: "📊", color: "#d4a84f" },
  writer: { emoji: "✍️", color: "#de8a6a" },
  ops: { emoji: "🛠️", color: "#9a9187" },
}
const PALETTE = ["#7fa5ca", "#8fb08a", "#d4a84f", "#de8a6a", "#a18cd1", "#6fb3b8", "#c98bb9"]

export function faceOf(id: string, color?: string) {
  const own = lookOf(id)
  const known = BUILT_IN[id]
  const hash = [...id].reduce((sum, char) => sum + char.charCodeAt(0), 0)
  return {
    emoji: own.emoji ?? known?.emoji ?? "🤖",
    color: color ?? known?.color ?? PALETTE[hash % PALETTE.length],
  }
}

export const isOwnAgent = (id: string) => !(id in BUILT_IN)

// Which skills and connectors one agent may use, kept in its permission rules: "all"
// adds nothing; a chosen set denies the rest. Later rules win, so these go after the
// access rules (see access.ts) and the allows after the blanket deny.
export type Reach = { skills: "all" | string[]; blockedServers: string[] }

const namespace = (server: string) => server.replace(/[^a-zA-Z0-9_-]/g, "_")

export function reachRules(reach: Reach): PermissionRule[] {
  const rules: PermissionRule[] = []
  if (reach.skills !== "all") {
    rules.push({ action: "skill", resource: "*", effect: "deny" })
    for (const id of reach.skills) rules.push({ action: "skill", resource: id, effect: "allow" })
  }
  // MCP tools are checked as <server>_<tool> (core/src/tool/mcp.ts).
  for (const server of reach.blockedServers)
    rules.push({ action: `${namespace(server)}_*`, resource: "*", effect: "deny" })
  return rules
}

export function reachOf(rules: PermissionRule[] | undefined, servers: string[]): Reach {
  const list = rules ?? []
  const limited = list.some((rule) => rule.action === "skill" && rule.resource === "*" && rule.effect === "deny")
  return {
    skills: limited
      ? list.filter((rule) => rule.action === "skill" && rule.effect === "allow").map((rule) => rule.resource)
      : "all",
    blockedServers: servers.filter((server) =>
      list.some((rule) => rule.action === `${namespace(server)}_*` && rule.effect === "deny"),
    ),
  }
}

// The access part of an agent's rules, without the reach part.
export const withoutReach = (rules: PermissionRule[] | undefined) =>
  (rules ?? []).filter((rule) => rule.action !== "skill" && !rule.action.endsWith("_*"))
