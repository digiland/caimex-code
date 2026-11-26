import { createResource, createSignal, For, Show } from "solid-js"
import type { PermissionReply, PermissionRequest, QuestionRequest, Session } from "../api"
import { tidyPath } from "../format"
import { Icon } from "../icons"
import type { Workspace } from "../workspace"
import { tierOf } from "./transcript"

type JobMeta = {
  unattended?: boolean
  approvalMode?: "hold" | "deny"
  maxCostUsd?: number
  timeoutMs?: number
  name?: string
}

type ApprovalEntry =
  | {
      kind: "permission"
      key: string
      sessionID: string
      title: string
      unattended: boolean
      updated: number
      request: PermissionRequest
    }
  | {
      kind: "question"
      key: string
      sessionID: string
      title: string
      unattended: boolean
      updated: number
      request: QuestionRequest
    }

const ACTIONS: Record<string, string> = {
  read: "Read a file",
  grep: "Search files",
  glob: "List files",
  bash: "Run a command",
  shell: "Run a command",
  edit: "Edit a file",
  write: "Write a file",
  external_directory: "Reach outside this folder",
  webfetch: "Open a web page",
  websearch: "Search the web",
}

function jobInfo(session: Session | undefined): JobMeta | undefined {
  const meta = (session?.metadata as { caimexJob?: JobMeta } | undefined)?.caimexJob
  return meta && typeof meta === "object" ? meta : undefined
}

export function Approvals(props: {
  ws: Workspace
  onOpen: (sessionID: string) => void
  onClose: () => void
}) {
  const ws = props.ws
  const [busyID, setBusyID] = createSignal<string>()
  const [error, setError] = createSignal<string>()

  const [items, { refetch }] = createResource(
    () => {
      const unattendedIDs = ws.sessions.list
        .filter((session) => jobInfo(session)?.unattended === true)
        .map((session) => session.id)
      return [...new Set([...ws.waiting(), ...unattendedIDs])]
    },
    async (ids) => {
      const results = await Promise.all(
        ids.map(async (sessionID) => {
          const session = ws.sessions.list.find((item) => item.id === sessionID)
          const job = jobInfo(session)
          const unattended = job?.unattended === true
          const title = job?.name?.trim() || ws.threadTitle(sessionID)
          const updated = session?.time.updated ?? 0
          const [permissions, questions] = await Promise.all([
            ws
              .api()
              .permissions(sessionID)
              .catch(() => [] as PermissionRequest[]),
            ws
              .api()
              .questions(sessionID)
              .catch(() => [] as QuestionRequest[]),
          ])
          const list: ApprovalEntry[] = [
            ...permissions.map((request) => ({
              kind: "permission" as const,
              key: `perm-${sessionID}-${request.id}`,
              sessionID,
              title,
              unattended,
              updated,
              request,
            })),
            ...questions.map((request) => ({
              kind: "question" as const,
              key: `q-${sessionID}-${request.id}`,
              sessionID,
              title,
              unattended,
              updated,
              request,
            })),
          ]
          return list
        }),
      )
      return results
        .flat()
        .sort((a, b) => Number(b.unattended) - Number(a.unattended) || b.updated - a.updated)
    },
  )

  const list = () => (items.error ? [] : (items.latest ?? []))
  const home = () => ws.places()?.home

  function refresh() {
    setError(undefined)
    ws.refreshPulse()
    void refetch()
  }

  async function reply(entry: Extract<ApprovalEntry, { kind: "permission" }>, decision: PermissionReply) {
    setBusyID(entry.key)
    setError(undefined)
    try {
      await ws.api().decide(entry.sessionID, entry.request.id, decision)
      ws.conversations.settle(entry.sessionID, "permissions", entry.request.id)
      ws.refreshPulse()
      await refetch()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusyID(undefined)
    }
  }

  return (
    <div class="overlay" onMouseDown={props.onClose}>
      <div
        class="dialog library"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.key === "Escape" && props.onClose()}
      >
        <header>
          <div class="approvals-title">
            <Icon name="shield" size={16} />
            <h2>Approvals</h2>
            <Show when={list().length > 0}>
              <span class="count">{list().length}</span>
            </Show>
          </div>
          <div class="approvals-head-actions">
            <button class="button quiet" onClick={refresh} disabled={items.loading}>
              {items.loading ? "Refreshing…" : "Refresh"}
            </button>
            <button class="ghost" title="Close" onClick={props.onClose}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </header>
        <div class="library-body">
          <Show when={error()}>
            <p class="lib-error">{error()}</p>
          </Show>
          <Show
            when={list().length > 0}
            fallback={
              <p class="empty">
                {items.loading
                  ? "Checking waiting threads…"
                  : "Nothing needs you. Questions from threads, and automations set to wait for your OK, show up here."}
              </p>
            }
          >
            <div class="approvals-list">
              <For each={list()}>
                {(entry) => (
                  <div class="approval-card">
                    <div class="approval-head">
                      <span class={`dot ${entry.kind === "permission" ? tierOf(entry.request.action) : "write"}`} />
                      <strong class="truncate">{entry.title}</strong>
                      <Show when={entry.unattended}>
                        <span class="approval-badge scheduled">Scheduled</span>
                      </Show>
                      <span class="approval-badge">
                        {entry.kind === "permission" ? entry.request.action : "question"}
                      </span>
                    </div>
                    <Show
                      when={entry.kind === "permission"}
                      fallback={
                        (() => {
                          const q = entry as Extract<ApprovalEntry, { kind: "question" }>
                          return (
                            <>
                              <div class="approval-preview">
                                <For each={q.request.questions}>
                                  {(item) => (
                                    <p class="approval-question">
                                      <strong>{item.header ? `${item.header}: ` : ""}</strong>
                                      {item.question}
                                    </p>
                                  )}
                                </For>
                              </div>
                              <div class="ask-actions">
                                <button class="button primary" onClick={() => props.onOpen(q.sessionID)}>
                                  Open thread
                                </button>
                              </div>
                            </>
                          )
                        })()
                      }
                    >
                      {(() => {
                        const perm = entry as Extract<ApprovalEntry, { kind: "permission" }>
                        const command = (perm.request.metadata as { command?: string } | undefined)?.command
                        const resources = perm.request.resources.map((resource) => tidyPath(resource, home())).join("\n")
                        const label = ACTIONS[perm.request.action] ?? `Use ${perm.request.action}`
                        const acting = () => busyID() === perm.key
                        return (
                          <>
                            <p class="approval-action">{label}</p>
                            <Show when={command || resources}>
                              <pre class="ask-what">{command ?? resources}</pre>
                            </Show>
                            <div class="ask-actions">
                              <button
                                class="button primary"
                                disabled={acting()}
                                onClick={() => void reply(perm, "once")}
                              >
                                Allow once
                              </button>
                              <button
                                class="button"
                                disabled={acting()}
                                title={
                                  perm.request.save?.length
                                    ? `Stop asking for: ${perm.request.save.join(", ")}`
                                    : undefined
                                }
                                onClick={() => void reply(perm, "always")}
                              >
                                Always allow
                              </button>
                              <button
                                class="button quiet"
                                disabled={acting()}
                                onClick={() => void reply(perm, "reject")}
                              >
                                Decline
                              </button>
                              <span class="spacer" />
                              <button class="button quiet" onClick={() => props.onOpen(perm.sessionID)}>
                                Open thread
                              </button>
                            </div>
                          </>
                        )
                      })()}
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
