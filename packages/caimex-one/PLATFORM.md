# Caimex One as the whole platform

Plan, 2026-11-17, revised after a review by Fable (advisor) against the code, and with
Anthropic's Claude Duet as the guide for the proactive features. Goal: one assistant
that you meet on the Mac, the phone, the web and in your messaging apps, with one
memory, one set of skills and one account, and that works for you while you are away.

## Where we are

| Piece | Runs where | Owns | Problem |
|---|---|---|---|
| Gateway (Caimex API) | Server | Sign-in, models, billing, speech, images, hosted MCP | None, keep as is |
| v2 service (`caimex` CLI, opencode fork) | The Mac | Threads, tools, plugins, skills, memory, goals, code, **a scheduler** (`core/src/schedule.ts`, off behind `experimental.schedules`) | Only on the Mac; stops when it sleeps |
| Caimex One | The Mac | Chat, Code, Agents, Library, Studio, dictation | Only a client of the local service |
| Hermes Agent | The Mac (launchd), Python | Its own loop, memory, skills, cron (~20k lines of failure handling), ~26 messaging adapters, profiles, the `:8642` API the phones use | A second brain whose memory and skills never meet the v2 service's; local patches re-applied after each update |
| Mobile apps | Phone | Chat, Code tab, Kairo | Talk to the gateway and Hermes, not to the engine the desktop uses |
| Caimex Code.app | The Mac | 1.x client | Replaced by Caimex One |

## Decision

**One engine: the v2 service.** Hermes is retired gradually, by porting what it does well,
not by pretending it is small:

- **Schedules** already exist in the service: cron, intervals, one-offs, time zones, a
  leader lease against double firing, idempotent wakes, retries and condition checks with
  no model call. They need turning on, a safe unattended mode, and a page.
- **Hermes's cron lessons to port as behaviour, not code:** a catch-up policy per job, a
  run ledger, at-most-once delivery of results.
- **Channels** are a real subsystem (Hermes's Telegram adapter alone has tests for
  formatting, chunking, retries and update admission). Telegram first, the others later.
- **Profiles and the phones' API** need a counterpart before Hermes can go: the hosted
  service (phase 3).

Hermes stays running, untouched, until each piece has a replacement in real use.

## What Claude Duet adds to the picture

Duet is Anthropic's proactive assistant: one ongoing thread, a morning brief, checks on
your connected apps every few hours, background work on its own machine, and an approval
gate before anything consequential. Most of it maps onto pieces we have or plan:

| Duet | Caimex One |
|---|---|
| Morning brief | A ready-made schedule: weekdays 08:00, Research role, "summarise what needs me today" over connections |
| Checks every few hours, speaks only when needed | Schedules with an `if` condition (the scheduler checks with no model call) plus "reply NOTHING if nothing needs me" and no notification for empty runs |
| One ongoing thread, type or talk | Each job is one thread you can open, read and reply in; dictation already works |
| Runs on its own machine | The hosted service (phase 3) |
| Notifies when done or needs review | `notify` tool today; phone push and Telegram later |
| Shows the exact action and waits for approval | Phase 1 refuses instead (safe, never hangs); phase 2 adds an **approvals inbox** that holds the action and pings you |
| Hard limits even with approval | A fixed deny list for unattended threads: payments, moving money, trading, deleting outside the job folder |
| Disconnect any app, choose what to hear about | Connections page (exists); per-job notification setting |
| Inherits memory, skills, connections | Already shared inside the service; across devices in phase 2 |

## Work, in order

### Phase 1: scheduled work, safely (this change)

1. **Service:** list every schedule in one call (`GET /api/experimental/schedule` without a
   session), so one page can show them all.
2. **Unattended threads** (`caimex-work/src/unattended.ts`): a job's thread carries
   `metadata.caimexJob.unattended`; there, every "ask" becomes "deny" with a reason the
   model can act on. Allows and denies are untouched.
3. **Caimex One → Scheduled** (sidebar): turn scheduling on (writes
   `experimental.schedules` to the global config), add a job (name, what to do, role,
   when: once / every N / daily / weekdays / weekly / custom cron), see next and last run,
   open its thread, run now, pause, resume, delete. A morning-brief starter.
4. Each job is one thread in its own folder; each run is a new turn in it. The scheduler's
   own tools (`schedule_create`, …) also work from any thread once scheduling is on.

### Phase 2: approvals and reach

- **Approvals inbox:** unattended asks are held, not refused; Caimex One and the phone show
  the exact action; approve or decline; the run continues.
- **Telegram channel** as a single process-wide worker (not per folder: plugin setup runs
  once per folder), with a lease, a persisted update offset and a claim-once outbox. Bot
  token in a real secret store that works headless (today's `secrets.json` is a 0600 file).
- Job results delivered to Telegram; notification settings per job.
- Spend cap and hard timeout per run.

### Phase 3: one memory, then the hosted service

- Memory and learned skills synced through the gateway first, so a hosted service starts
  knowing what the Mac knows (otherwise it is a third, empty brain).
- Package the v2 service + plugins as a container per user behind gateway sign-in.
- Mobile apps move from Hermes to it; Caimex One can point at "This Mac" or "Cloud".

### Phase 4: retire

- Hermes off once phones, schedules and channels have run on the service for two weeks
  without falling back. Archive `hermes-patches/`.
- Caimex Code.app retired once Caimex One ships auto-update.

### Phase 5: the rest of Caimex One

Auto-update and release job, live voice calls, browser and terminal panes, Studio for
video, more channels (WhatsApp Business, Slack, email).

## Risks

- **Unattended work:** asks are denied in phase 1, so a job does less rather than
  something unapproved; every run is a normal thread you can read.
- **Mac sleep:** local jobs run only while the Mac is awake; the scheduler skips missed
  slots and fires the next one. Phase 3 fixes this.
- **Public entry points (Telegram):** allow-list by user id before the model sees anything.
- **Plugin and service changes need a service restart,** which interrupts running work.
