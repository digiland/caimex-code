import { describe, expect } from "bun:test"
import { $ } from "bun"
import path from "path"
import { Effect, Layer } from "effect"
import { Money } from "@opencode/schema/money"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Permission } from "@opencode/core/permission"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionExecution } from "@opencode/core/session/execution"
import { SessionMessage } from "@opencode/core/session/message"
import { SessionStore } from "@opencode/core/session/store"
import { SubagentJob } from "@opencode/core/session/subagent-job"
import { Tool } from "@opencode/core/tool"
import { SubagentTool } from "@opencode/core/tool/plugin/subagent"
import { Worktree } from "@opencode/core/worktree"
import { makeGlobalNode, makeLocationNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { initRepo } from "./fixture/git"
import { tempGlobalLayer } from "./fixture/global"
import { offlineModels } from "./fixture/models"
import { tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const childText = "worktree child response"
const childModel = Model.Ref.make({ id: Model.ID.make("child"), providerID: Provider.ID.make("test") })
const parentModel = Model.Ref.make({ id: Model.ID.make("parent"), providerID: Provider.ID.make("test") })
const tokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

const executionNode = makeGlobalNode({
  service: SessionExecution.Service,
  layer: Layer.effect(
    SessionExecution.Service,
    Effect.gen(function* () {
      const bus = yield* Bus.Service
      const completed = new Set<Session.ID>()
      const complete = Effect.fn("SubagentWorktreeTest.complete")(function* (sessionID: Session.ID) {
        if (completed.has(sessionID)) return
        completed.add(sessionID)
        const assistantMessageID = SessionMessage.ID.create()
        yield* bus.publish(SessionEvent.Step.Started, {
          sessionID,
          assistantMessageID,
          agent: Agent.ID.make("reviewer"),
          model: childModel,
          started: 0,
        })
        yield* bus.publish(SessionEvent.Text.Started, {
          sessionID,
          assistantMessageID,
          ordinal: 0,
        })
        yield* bus.publish(SessionEvent.Text.Ended, {
          sessionID,
          assistantMessageID,
          ordinal: 0,
          text: childText,
        })
        yield* bus.publish(SessionEvent.Step.Ended, {
          sessionID,
          assistantMessageID,
          finish: "stop",
          cost: Money.USD.zero,
          tokens,
        })
      })
      return SessionExecution.Service.of({
        active: Effect.succeed(new Set()),
        isActive: () => Effect.succeed(false),
        resume: complete,
        wake: () => Effect.void,
        interrupt: () => Effect.succeed(false),
        awaitIdle: (sessionID) => complete(sessionID).pipe(Effect.exit, Effect.asVoid),
      })
    }),
  ),
  deps: [Bus.node, SessionStore.node],
})

const subagentPluginSupervisor = makeLocationNode({
  name: "test/subagent-worktree-plugins",
  layer: Layer.effectDiscard(
    Effect.gen(function* () {
      const hooks = yield* PluginHooks.Service
      yield* registerToolPlugin(SubagentTool.Plugin, {}, (name, callback) => hooks.register("tool", name, callback))
    }),
  ),
  deps: [
    Agent.node,
    Config.node,
    Model.node,
    Permission.node,
    Session.node,
    Job.node,
    SubagentJob.node,
    Tool.node,
    PluginHooks.node,
    Worktree.node,
  ],
})

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      Database.node,
      Bus.node,
      Job.node,
      Session.node,
      SessionExecution.node,
      LocationServiceMap.node,
      Worktree.node,
    ]),
    [
      SessionExecution.node.replace(executionNode),
      Global.node.replace(tempGlobalLayer),
      PluginSupervisor.node.replace(subagentPluginSupervisor),
      offlineModels,
    ],
  ),
)

const setupAgents = (location: Location.Ref) =>
  Effect.gen(function* () {
    const locations = yield* LocationServiceMap.Service
    yield* Plugin.Service.use((plugins) => plugins.awaitActivation).pipe(Effect.provide(locations.get(location)))
    yield* Agent.Service.use((agents) =>
      agents.transform((editor) => {
        editor.update(toolIdentity.agent, (agent) => {
          agent.mode = "primary"
          agent.permissions.push({ action: "*", resource: "*", effect: "allow" })
        })
        editor.update(Agent.ID.make("reviewer"), (agent) => {
          agent.mode = "subagent"
          agent.model = childModel
        })
      }),
    ).pipe(Effect.provide(locations.get(location)))
  })

describe("SubagentTool worktree isolation", () => {
  it.effect("Session.create accepts an explicit location alongside parentID while inheriting metadata and permissions", () =>
    Effect.gen(function* () {
      const parentDir = yield* tmpdirScoped()
      const childDir = yield* tmpdirScoped()
      const sessions = yield* Session.Service
      const permissions = [{ action: "edit", resource: "*", effect: "allow" as const }]
      const parent = yield* sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(parentDir.path) }),
        metadata: { ticket: "ENG-42" },
        permissions,
      })

      const child = yield* sessions.create({
        parentID: parent.id,
        location: Location.Ref.make({ directory: AbsolutePath.make(childDir.path) }),
        title: "worktree child",
      })

      expect(child.parentID).toBe(parent.id)
      expect(child.location.directory).toBe(AbsolutePath.make(childDir.path))
      expect(child.metadata).toEqual({ ticket: "ENG-42" })
      expect(child.permissions).toEqual(permissions)
    }),
  )

  it.live("rejects workspace=worktree when experimental.subagent_worktree is disabled", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => initRepo(dir.path))
          const sessions = yield* Session.Service
          const parent = yield* sessions.create({
            location: Location.Ref.make({ directory: AbsolutePath.make(dir.path) }),
            model: parentModel,
          })
          yield* setupAgents(parent.location)
          const locations = yield* LocationServiceMap.Service
          const registry = yield* Tool.Service.pipe(Effect.provide(locations.get(parent.location)))

          const result = yield* executeTool(registry, {
            sessionID: parent.id,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-worktree-disabled",
              name: SubagentTool.name,
              input: {
                agent: "reviewer",
                description: "Disabled worktree",
                prompt: "check",
                workspace: "worktree",
              },
            },
          }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "-subagent_worktree")))

          expect(result).toEqual({
            status: "error",
            error: {
              type: "tool.execution",
              message: expect.stringContaining("experimental.subagent_worktree"),
            },
          })
        }),
      ),
    ),
  )

  it.live("maps non-git worktree failures to a clear ToolFailure", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const parent = yield* sessions.create({
            location: Location.Ref.make({ directory: AbsolutePath.make(dir.path) }),
            model: parentModel,
          })
          yield* setupAgents(parent.location)
          const locations = yield* LocationServiceMap.Service
          const registry = yield* Tool.Service.pipe(Effect.provide(locations.get(parent.location)))

          const result = yield* executeTool(registry, {
            sessionID: parent.id,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-worktree-nongit",
              name: SubagentTool.name,
              input: {
                agent: "reviewer",
                description: "Non git dir",
                prompt: "check",
                workspace: "worktree",
              },
            },
          }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "subagent_worktree")))

          expect(result).toEqual({
            status: "error",
            error: {
              type: "tool.execution",
              message: expect.stringContaining("worktree"),
            },
          })
        }),
      ),
    ),
  )

  it.live("creates an isolated git worktree session for foreground and background subagents", () =>
    tmpdirScoped().pipe(
      Effect.flatMap((dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() => initRepo(dir.path))
          const sessions = yield* Session.Service
          const worktrees = yield* Worktree.Service
          const parent = yield* sessions.create({
            location: Location.Ref.make({ directory: AbsolutePath.make(dir.path) }),
            model: parentModel,
            metadata: { trace: "parent-trace" },
          })
          yield* setupAgents(parent.location)
          const locations = yield* LocationServiceMap.Service
          const registry = yield* Tool.Service.pipe(Effect.provide(locations.get(parent.location)))

          const foreground = yield* executeTool(registry, {
            sessionID: parent.id,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-worktree-fg",
              name: SubagentTool.name,
              input: {
                agent: "reviewer",
                description: "Fix auth bug",
                prompt: "fix auth",
                workspace: "worktree",
              },
            },
          }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "subagent_worktree")))

          expect(foreground.status).toBe("completed")
          const fgWorktree = foreground.output?.worktree
          expect(fgWorktree).toBeDefined()
          expect(fgWorktree.directory).not.toBe(dir.path)
          expect(fgWorktree.branch).toContain("fix-auth-bug")
          yield* Effect.addFinalizer(() =>
            worktrees
              .remove({ projectID: parent.projectID, directory: AbsolutePath.make(fgWorktree.directory), force: true })
              .pipe(Effect.ignore),
          )
          expect(yield* Effect.promise(() => Bun.file(path.join(fgWorktree.directory, ".git")).exists())).toBe(true)
          const checkedOutBranch = (yield* Effect.promise(() =>
            $`git symbolic-ref --short HEAD`.cwd(fgWorktree.directory).quiet().text(),
          )).trim()
          expect(checkedOutBranch).toBe(fgWorktree.branch)
          expect(foreground.metadata).toEqual({
            sessionID: foreground.output.sessionID,
            status: "completed",
            worktree: fgWorktree,
          })
          expect(foreground.content).toEqual([
            {
              type: "text",
              text: `<subagent sessionID="${foreground.output.sessionID}" state="completed" worktree="${fgWorktree.directory}" branch="${fgWorktree.branch}">\n${childText}\n</subagent>`,
            },
          ])
          const fgChild = yield* sessions.get(foreground.output.sessionID)
          expect(fgChild.parentID).toBe(parent.id)
          expect(fgChild.location.directory).toBe(AbsolutePath.make(fgWorktree.directory))
          expect(fgChild.metadata).toEqual({
            trace: "parent-trace",
            subagentWorktree: fgWorktree,
          })

          const background = yield* executeTool(registry, {
            sessionID: parent.id,
            ...toolIdentity,
            call: {
              type: "tool-call",
              id: "call-worktree-bg",
              name: SubagentTool.name,
              input: {
                agent: "reviewer",
                description: "Fix auth bug",
                prompt: "fix auth background",
                workspace: "worktree",
                background: true,
              },
            },
          }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "subagent_worktree")))

          expect(background.status).toBe("completed")
          const bgWorktree = background.output?.worktree
          expect(bgWorktree).toBeDefined()
          expect(bgWorktree.directory).not.toBe(fgWorktree.directory)
          yield* Effect.addFinalizer(() =>
            worktrees
              .remove({ projectID: parent.projectID, directory: AbsolutePath.make(bgWorktree.directory), force: true })
              .pipe(Effect.ignore),
          )
          expect(background.output.status).toBe("running")
          expect(background.output.output).toContain(bgWorktree.directory)
          expect(background.output.output).toContain(bgWorktree.branch)
          expect(background.metadata).toEqual({
            sessionID: background.output.sessionID,
            status: "running",
            worktree: bgWorktree,
          })
        }),
      ),
    ),
  )
})
