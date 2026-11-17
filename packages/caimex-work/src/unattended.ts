import type { Plugin } from "@opencode/plugin"

// Unattended threads. A scheduled job runs while nobody is watching, so anything that
// would stop to ask ("may I run this command?") would wait forever. In a thread marked
// unattended (session metadata `caimexJob.unattended`, set by Caimex One when it makes a
// job's thread) every "ask" becomes "deny", with a reason the model can read and act on.
// Rules that allow or deny are untouched, so a job can still do what its role allows
// without asking: read, search the web, write its reports.

export const UNATTENDED_REASON =
  "This is a scheduled job running while nobody is watching, so anything that needs approval is refused. " +
  "Do what you can without it, and say in your reply what you could not do and why."

type Metadata = { caimexJob?: { unattended?: boolean } } | undefined

export function isUnattended(metadata: unknown) {
  return (metadata as Metadata)?.caimexJob?.unattended === true
}

export async function registerUnattended(ctx: Plugin.Context) {
  // A thread's mark only changes when Caimex One edits the job, so a short cache is enough.
  const cache = new Map<string, { value: boolean; at: number }>()
  const unattended = async (sessionID: string) => {
    const hit = cache.get(sessionID)
    if (hit && Date.now() - hit.at < 30_000) return hit.value
    const session = await ctx.session.get({ sessionID: sessionID as never }).catch(() => undefined)
    const value = isUnattended((session as { metadata?: unknown } | undefined)?.metadata)
    cache.set(sessionID, { value, at: Date.now() })
    return value
  }
  // Older services have no permission hook; they have no scheduler either, so nothing is lost.
  if (typeof ctx.permission?.hook !== "function") return
  await ctx.permission
    .hook("evaluate", async (event) => {
      if (event.effect !== "ask") return
      if (!(await unattended(String(event.sessionID)))) return
      event.effect = "deny"
      event.message = UNATTENDED_REASON
    })
    .catch(() => {})
}
