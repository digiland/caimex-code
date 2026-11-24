import { describe, expect, test } from "bun:test"
import { existsSync, realpathSync } from "fs"
import fs from "fs/promises"
import path from "path"
import { Effect, Layer } from "effect"
import { Agent } from "@opencode/core/agent"
import { App } from "@opencode/core/app"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Environment } from "@opencode/core/environment/index"
import { FileAccess } from "@opencode/core/file-access"
import { Flag } from "@opencode/core/flag"
import { Job } from "@opencode/core/job"
import { Location } from "@opencode/core/location"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { Model } from "@opencode/core/model"
import { Permission } from "@opencode/core/permission"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Plugin } from "@opencode/core/plugin"
import { PluginSupervisor } from "@opencode/core/plugin/supervisor"
import { Provider } from "@opencode/core/provider"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { SessionExecution } from "@opencode/core/session/execution"
import { Shell } from "@opencode/core/shell"
import { ShellSandbox } from "@opencode/core/shell/sandbox"
import { ShellSelect } from "@opencode/core/shell/select"
import { Tool } from "@opencode/core/tool"
import { ShellTool } from "@opencode/core/tool/plugin/shell"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { filesystem } from "@opencode/util/effect/app-node-platform"
import { tempGlobalLayer } from "./fixture/global"
import { disabledPersistentPtyLayer } from "./fixture/persistent-pty"
import { offlineModels } from "./fixture/models"
import { tmpdir, tmpdirScoped } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const canApplySeatbelt =
  process.platform === "darwin" &&
  existsSync("/usr/bin/sandbox-exec") &&
  Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/bin/true"]).exitCode === 0

const shellPluginSupervisor = makeLocationNode({
  name: "test/shell-sandbox-plugins",
  layer: Layer.effectDiscard(registerToolPlugin(ShellTool.Plugin)),
  // The services upstream's shell tool needs (as in tool-shell.test.ts).
  deps: [
    Agent.node,
    Config.node,
    Environment.node,
    FileAccess.node,
    Flag.node,
    Permission.node,
    Session.node,
    Job.node,
    Location.node,
    Shell.node,
    Shell.daemonNode,
    ShellSelect.node,
    Bus.node,
    Tool.node,
  ],
})

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      PersistentPty.node,
      Shell.daemonNode,
      Database.node,
      Bus.node,
      Job.node,
      Session.node,
      SessionExecution.node,
      LocationServiceMap.node,
      filesystem,
      FSUtil.node,
      Global.node,
    ]),
    [
      PersistentPty.node.replace(disabledPersistentPtyLayer),
      SessionExecution.node.replace(SessionExecution.noopLayer),
      Permission.node.replace(permissionLayer()),
      Global.node.replace(tempGlobalLayer),
      PluginSupervisor.node.replace(shellPluginSupervisor),
      offlineModels,
    ],
  ),
)

describe("ShellSandbox", () => {
  test("generates a Seatbelt profile with workspace-restricted writes and network policy", () => {
    const denied = ShellSandbox.seatbeltProfile({
      workdir: "/workspace/project",
      allowNetwork: false,
      tempDir: "/tmp/oc-temp",
    })
    expect(denied).toContain("(version 1)")
    expect(denied).toContain("(deny default)")
    expect(denied).toContain("(allow process*)")
    expect(denied).toContain("(allow sysctl-read)")
    expect(denied).toContain("(allow mach-lookup)")
    expect(denied).toContain("(allow ipc-posix*)")
    expect(denied).toContain("(allow file-read*)")
    expect(denied).toContain('(subpath "/workspace/project")')
    expect(denied).toContain('(subpath "/tmp/oc-temp")')
    expect(denied).toContain('(subpath "/private/tmp")')
    expect(denied).toContain('(subpath "/tmp")')
    expect(denied).toContain('(literal "/dev/null")')
    expect(denied).toContain('(literal "/dev/tty")')
    expect(denied).toContain('(regex #"^/dev/fd/")')
    expect(denied).toContain("(allow network* (local unix))")
    expect(denied).not.toContain("(allow network*)")

    const allowed = ShellSandbox.seatbeltProfile({
      workdir: "/workspace/project",
      allowNetwork: true,
      tempDir: "/tmp/oc-temp",
    })
    expect(allowed).toContain("(allow network*)")
    expect(allowed).not.toContain("(allow network* (local unix))")
  })

  test("escapes backslashes and double quotes in Seatbelt profile paths", () => {
    const profile = ShellSandbox.seatbeltProfile({
      workdir: '/tmp/dir"quote\\slash',
      extraWritable: ["/tmp/extra-dir"],
      allowNetwork: false,
      tempDir: '/tmp/tmp"dir\\name',
    })
    expect(profile).toContain('(subpath "/tmp/dir\\"quote\\\\slash")')
    expect(profile).toContain('(subpath "/tmp/extra-dir")')
    expect(profile).toContain('(subpath "/tmp/tmp\\"dir\\\\name")')
  })

  test("refuses to wrap paths containing control characters", () => {
    const wrapped = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", "echo hi"],
      workdir: "/tmp/bad\npath",
      platform: "darwin",
    })
    expect(wrapped.sandboxed).toBe(false)
    expect(wrapped.reason).toContain("control characters")
  })

  test("wraps commands appropriately for darwin", () => {
    const darwin = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", "echo hi"],
      workdir: "/workspace/project",
      tempDir: "/tmp/oc-temp",
      platform: "darwin",
    })
    if (!existsSync("/usr/bin/sandbox-exec")) {
      expect(darwin.sandboxed).toBe(false)
      return
    }
    expect(darwin.sandboxed).toBe(true)
    expect(darwin.backend).toBe("seatbelt")
    expect(darwin.command).toBe("/usr/bin/sandbox-exec")
    expect(darwin.args[0]).toBe("-p")
    expect(darwin.args[1]).toContain('(subpath "/workspace/project")')
    expect(darwin.args.slice(2)).toEqual(["--", "/bin/sh", "-c", "echo hi"])
  })

  test("wraps commands appropriately for linux and win32", () => {
    const win32 = ShellSandbox.wrap({
      shell: "pwsh.exe",
      args: ["-Command", "Write-Output hi"],
      workdir: "C:/workspace",
      platform: "win32",
    })
    expect(win32).toEqual({
      command: "pwsh.exe",
      args: ["-Command", "Write-Output hi"],
      sandboxed: false,
      reason: 'OS shell sandbox is not supported on platform "win32"',
    })

    const linux = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", "echo hi"],
      workdir: "/workspace/project",
      platform: "linux",
    })
    const bwrap = Bun.which("bwrap")
    if (!bwrap) {
      expect(linux.sandboxed).toBe(false)
      expect(linux.command).toBe("/bin/sh")
      expect(linux.args).toEqual(["-c", "echo hi"])
      expect(linux.reason).toContain("bwrap")
      return
    }
    expect(linux).toEqual({
      command: bwrap,
      args: [
        "--ro-bind",
        "/",
        "/",
        "--bind",
        "/workspace/project",
        "/workspace/project",
        "--bind",
        "/tmp",
        "/tmp",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--unshare-net",
        "--",
        "/bin/sh",
        "-c",
        "echo hi",
      ],
      sandboxed: true,
      backend: "bwrap",
    })
    const linuxWithNet = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", "echo hi"],
      workdir: "/workspace/project",
      allowNetwork: true,
      platform: "linux",
    })
    expect(linuxWithNet.args).not.toContain("--unshare-net")
  })

  test.skipIf(!canApplySeatbelt)("enforces Seatbelt write restrictions on darwin", async () => {
    await using root = await tmpdir("opencode-seatbelt-")
    const workdir = path.join(root.path, "workdir")
    const outside = path.join(root.path, "outside")
    const tempDir = path.join(root.path, "tmp")
    await Promise.all([fs.mkdir(workdir), fs.mkdir(outside), fs.mkdir(tempDir)])

    const insideTarget = path.join(workdir, "allowed.txt")
    const insideWrapped = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", `printf allowed > '${insideTarget}'`],
      workdir,
      tempDir,
      platform: "darwin",
    })
    const insideResult = Bun.spawnSync([insideWrapped.command, ...insideWrapped.args], { cwd: workdir })
    expect(insideResult.exitCode).toBe(0)
    expect(await Bun.file(insideTarget).text()).toBe("allowed")

    const outsideTarget = path.join(outside, "blocked.txt")
    const outsideWrapped = ShellSandbox.wrap({
      shell: "/bin/sh",
      args: ["-c", `printf blocked > '${outsideTarget}'`],
      workdir,
      tempDir,
      platform: "darwin",
    })
    const outsideResult = Bun.spawnSync([outsideWrapped.command, ...outsideWrapped.args], { cwd: workdir })
    expect(outsideResult.exitCode).not.toBe(0)
    expect(await Bun.file(outsideTarget).exists()).toBe(false)
  })

  const darwinLive = canApplySeatbelt ? it.live : it.live.skip
  darwinLive("ShellTool records sandboxed metadata and blocks writes outside workspace on darwin", () =>
    Effect.gen(function* () {
      const root = yield* tmpdirScoped("opencode-shell-tool-sandbox-")
      const workdir = path.join(root.path, "workspace")
      const outside = path.join(root.path, "outside")
      yield* Effect.promise(() => Promise.all([fs.mkdir(workdir), fs.mkdir(outside)]))

      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        location: Location.Ref.make({ directory: AbsolutePath.make(workdir) }),
        model: Model.Ref.make({ id: Model.ID.make("test"), providerID: Provider.ID.make("test") }),
      })
      const locations = yield* LocationServiceMap.Service
      const locationLayer = locations.get(session.location)
      yield* Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        yield* plugins.awaitActivation
        const registry = yield* Tool.Service

        const allowed = yield* executeTool(registry, {
          sessionID: session.id,
          ...toolIdentity,
          call: {
            type: "tool-call",
            id: "call-sandbox-inside",
            name: ShellTool.name,
            input: { command: "printf ok > inside.txt", sandbox: true },
          },
        }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "-shell_sandbox")))
        expect(allowed.status).toBe("completed")
        expect(allowed.metadata).toMatchObject({ exit: 0, sandboxed: true })
        expect(yield* Effect.promise(() => Bun.file(path.join(workdir, "inside.txt")).text())).toBe("ok")

        const blockedFile = path.join(realpathSync(outside), "escaped.txt")
        const blocked = yield* executeTool(registry, {
          sessionID: session.id,
          ...toolIdentity,
          call: {
            type: "tool-call",
            id: "call-sandbox-outside",
            name: ShellTool.name,
            input: { command: `printf no > '${blockedFile}'`, sandbox: true },
          },
        }).pipe(Effect.provide(Layer.succeed(Flag.Overrides, "-shell_sandbox")))
        expect(blocked.status).toBe("completed")
        expect(blocked.metadata?.sandboxed).toBe(true)
        expect(blocked.metadata?.exit).not.toBe(0)
        expect(yield* Effect.promise(() => Bun.file(blockedFile).exists())).toBe(false)

        const disabled = yield* executeTool(registry, {
          sessionID: session.id,
          ...toolIdentity,
          call: {
            type: "tool-call",
            id: "call-sandbox-off",
            name: ShellTool.name,
            input: { command: "printf off", sandbox: false },
          },
        }).pipe(Effect.provide(Layer.merge(App.layer({ channel: "dev" }), Layer.succeed(Flag.Overrides, "shell_sandbox"))))
        expect(disabled.status).toBe("completed")
        expect(disabled.metadata).toMatchObject({ exit: 0, sandboxed: false })
      }).pipe(Effect.provide(locationLayer), Effect.ensuring(locations.invalidate(session.location)))
    }),
  )
})
