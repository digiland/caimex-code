import type { Plugin } from "@opencode/plugin"
import { sendNotification } from "./tools"

// Unattended threads. A scheduled job runs while nobody is watching. Dangerous actions are
// always hard-denied, spend caps and timeouts are enforced per run, and remaining "ask"
// permissions either park on permission.asked ("hold") or refuse automatically ("deny").

export const UNATTENDED_REASON =
  "This is a scheduled job running while nobody is watching, so anything that needs approval is refused. " +
  "Do what you can without it, and say in your reply what you could not do and why."

export type CaimexJobMeta = {
  unattended?: boolean
  approvalMode?: "hold" | "deny"
  maxCostUsd?: number
  timeoutMs?: number
  name?: string
}

type Metadata = { caimexJob?: CaimexJobMeta } | undefined

const FINANCIAL_PATTERN = /\b(pay|payment|transfer|wire|stripe|billing|trade|buy_stock|sell_stock|withdraw)\b/i
const DESTRUCTIVE_BASH_PATTERNS = [
  /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\b/,
  /\bsudo\b/,
  /\bmkfs(?:\.[a-z0-9_-]+)?\b/,
  /\bdd\s+if=/,
  /\b(?:shutdown|reboot)\b/,
  /\bchmod\s+-R\s+0?777\b/,
  /\b(?:curl|wget)\b[^|\n]*\|\s*(?:(?:env|sudo)\s+)?(?:ba|z|da)?sh\b/i,
]
const SENSITIVE_PATH_PATTERNS = [
  /(?:^|[\s"'`=])~\/\.ssh(?:\/|\b|$)/,
  /\/\.ssh(?:\/|$|[\s"'`])/,
  /(?:^|[\s"'`=])~\/\.aws(?:\/|\b|$)/,
  /\/\.aws(?:\/|$|[\s"'`])/,
  /keychain/i,
  /\/etc\/(?:passwd|shadow)(?:\b|$)/,
  /caimex\/secrets/i,
]
const SENSITIVE_PATH_ACTIONS = new Set(["edit", "write", "read", "read_document", "bash", "shell", "delete", "external_directory"])
const OUTSIDE_PATH_PATTERN = /^(?:~(?:\/|$)|\/|[A-Za-z]:\/)|(?:^|\/)\.\.(?:\/|$)/

export function jobMeta(metadata: unknown): CaimexJobMeta | undefined {
  const meta = (metadata as Metadata)?.caimexJob
  return meta && typeof meta === "object" ? meta : undefined
}

export function isUnattended(metadata: unknown) {
  return jobMeta(metadata)?.unattended === true
}

export function hardDenyReason(action: string, resources: readonly string[]): string | undefined {
  if (FINANCIAL_PATTERN.test(action) || resources.some((resource) => FINANCIAL_PATTERN.test(resource))) {
    return "Financial, payment, and trading actions are hard-denied on unattended jobs."
  }
  if (action === "external_directory") {
    return "External directory access is hard-denied on unattended jobs."
  }
  if (action === "delete" && resources.some((resource) => OUTSIDE_PATH_PATTERN.test(resource.replace(/\\/g, "/")))) {
    return "Deleting files outside the job folder is hard-denied on unattended jobs."
  }
  if (SENSITIVE_PATH_ACTIONS.has(action)) {
    const hasSensitive = resources.some((resource) => {
      const normalized = resource.replace(/\\/g, "/")
      return SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(normalized))
    })
    if (hasSensitive) {
      return "Access to sensitive paths (SSH, AWS, keychain, system accounts, or Caimex secrets) is hard-denied on unattended jobs."
    }
  }
  if (action === "bash" || action === "shell") {
    const hasDestructive = resources.some((resource) =>
      DESTRUCTIVE_BASH_PATTERNS.some((pattern) => pattern.test(resource)),
    )
    if (hasDestructive) {
      return "Destructive shell command is hard-denied on unattended jobs."
    }
  }
  return undefined
}

export async function registerUnattended(
  ctx: Plugin.Context,
  notify: (title: string, message: string) => Promise<unknown> = sendNotification,
) {
  // A thread's mark only changes when Caimex One edits the job, so a short cache is enough.
  const cache = new Map<string, { meta: CaimexJobMeta | undefined; cost: number; at: number }>()
  const runs = new Map<string, { startedAt: number; startCost?: number }>()

  const sessionInfo = async (sessionID: string, force = false) => {
    const hit = !force ? cache.get(sessionID) : undefined
    if (hit && Date.now() - hit.at < 15_000) return hit
    const session = (await ctx.session.get({ sessionID: sessionID as never }).catch(() => undefined)) as
      | { metadata?: unknown; cost?: number }
      | undefined
    const entry = {
      meta: jobMeta(session?.metadata),
      cost: typeof session?.cost === "number" ? session.cost : 0,
      at: Date.now(),
    }
    cache.set(sessionID, entry)
    return entry
  }

  if (typeof ctx.session?.hook === "function") {
    await ctx.session
      .hook("prompt", async (event) => {
        const sessionID = String(event.sessionID)
        cache.delete(sessionID)
        const info = await sessionInfo(sessionID, true)
        runs.set(sessionID, { startedAt: Date.now(), startCost: info.cost })
      })
      .catch(() => {})
    await ctx.session
      .hook("experimental.idle", (event) => {
        const sessionID = String(event.sessionID)
        runs.delete(sessionID)
        cache.delete(sessionID)
      })
      .catch(() => {})
  }

  // Older services have no permission hook; they have no scheduler either, so nothing is lost.
  if (typeof ctx.permission?.hook !== "function") return
  await ctx.permission
    .hook("evaluate", async (event) => {
      const sessionID = String(event.sessionID)
      const { meta, cost } = await sessionInfo(sessionID)
      if (!meta || meta.unattended !== true) return
      if (event.effect === "deny") return

      const jobName = meta.name?.trim() || "Scheduled job"

      const denied = hardDenyReason(event.action, event.resources)
      if (denied) {
        event.effect = "deny"
        event.message = denied
        return
      }

      const run = runs.get(sessionID)
      const runCost = run?.startCost !== undefined ? Math.max(0, cost - run.startCost) : cost
      if (typeof meta.maxCostUsd === "number" && meta.maxCostUsd > 0 && runCost >= meta.maxCostUsd) {
        event.effect = "deny"
        event.message = `This scheduled job reached its spend limit ($${runCost.toFixed(2)} of $${meta.maxCostUsd.toFixed(2)}). Stop here and summarize your progress.`
        void notify(
          "Spend limit reached",
          `${jobName}: $${runCost.toFixed(2)} reached (limit $${meta.maxCostUsd.toFixed(2)})`,
        ).catch(() => {})
        return
      }

      const elapsed = run !== undefined ? Date.now() - run.startedAt : 0
      if (typeof meta.timeoutMs === "number" && meta.timeoutMs > 0 && elapsed >= meta.timeoutMs) {
        const limitSec = Math.max(1, Math.round(meta.timeoutMs / 1000))
        event.effect = "deny"
        event.message = `This scheduled job reached its time limit (${limitSec}s). Stop here and summarize your progress.`
        void notify("Time limit reached", `${jobName}: exceeded ${limitSec}s limit`).catch(() => {})
        return
      }

      if (event.effect !== "ask") return
      if (meta.approvalMode === "hold") {
        const resources = event.resources.join(", ") || "*"
        void notify("Approval needed", `${jobName}: ${event.action} (${resources})`).catch(() => {})
        return
      }
      event.effect = "deny"
      event.message = UNATTENDED_REASON
    })
    .catch(() => {})
}
