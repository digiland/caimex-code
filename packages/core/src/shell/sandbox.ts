export * as ShellSandbox from "./sandbox.js"

import { existsSync, readFileSync, realpathSync, statSync } from "fs"
import os from "os"
import path from "path"

export type Options = {
  enabled: boolean
  workdir: string
  extraWritable?: readonly string[]
  allowNetwork?: boolean
}

export type WrapInput = {
  shell: string
  args: readonly string[]
  workdir: string
  extraWritable?: readonly string[]
  allowNetwork?: boolean
  platform?: NodeJS.Platform
  tempDir?: string
}

export type WrapResult = {
  command: string
  args: string[]
  sandboxed: boolean
  backend?: "seatbelt" | "bwrap"
  reason?: string
}

const SEATBELT_EXEC = "/usr/bin/sandbox-exec"
const UNSAFE_PATH_CHARS = /[\r\n\0]/

function escapeSeatbeltString(value: string) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
}

function normalizePath(value: string) {
  if (value.length > 1) return value.replace(/\/+$/, "")
  return value
}

function expandSubpaths(value: string) {
  const normalized = normalizePath(value)
  if (!existsSync(normalized)) return [normalized]
  const resolved = normalizePath(realpathSync.native(normalized))
  return resolved === normalized ? [normalized] : [normalized, resolved]
}

function uniqueSubpaths(values: readonly string[]) {
  return Array.from(new Set(values.flatMap(expandSubpaths)))
}

/**
 * When `workdir` is a git worktree, `.git` is a file pointing to `<repo>/.git/worktrees/<name>`.
 * Return that gitdir (and its common `.git` dir when present) so git commands inside a sandboxed
 * worktree subagent can update refs/index safely.
 */
function worktreeGitDirs(workdir: string): string[] {
  const dotGit = path.join(workdir, ".git")
  if (!existsSync(dotGit)) return []
  const stat = statSync(dotGit)
  if (!stat.isFile()) return []
  const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"))
  if (!match) return []
  const gitDir = path.resolve(workdir, match[1].trim())
  const commonFile = path.join(gitDir, "commondir")
  if (!existsSync(commonFile)) return [gitDir]
  const common = path.resolve(gitDir, readFileSync(commonFile, "utf8").trim())
  return [gitDir, common]
}

/**
 * Generates a macOS Seatbelt `(version 1)` profile restricting writes to the
 * workspace, temporary directories, and standard device nodes while allowing
 * reads, process execution, and optional outbound network access.
 */
export function seatbeltProfile(input: {
  workdir: string
  extraWritable?: readonly string[]
  allowNetwork: boolean
  tempDir: string
}): string {
  const writable = uniqueSubpaths([
    input.workdir,
    ...(input.extraWritable ?? []),
    ...worktreeGitDirs(input.workdir),
    input.tempDir,
    "/private/tmp",
    "/tmp",
  ])
  const subpathRules = writable.map((dir) => `  (subpath "${escapeSeatbeltString(dir)}")`)
  const networkRule = input.allowNetwork ? "(allow network*)" : "(allow network* (local unix))"
  return [
    "(version 1)",
    "(deny default)",
    "(allow process*)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow mach-lookup)",
    "(allow ipc-posix*)",
    "(allow file-read*)",
    "(allow file-ioctl)",
    "(allow file-write*",
    ...subpathRules,
    '  (literal "/dev/null")',
    '  (literal "/dev/tty")',
    '  (regex #"^/dev/fd/")',
    ")",
    networkRule,
  ].join("\n")
}

/**
 * Wraps a shell command invocation in an OS-level sandbox when supported by the
 * current platform (`sandbox-exec` on macOS, `bwrap` on Linux).
 */
export function wrap(input: WrapInput): WrapResult {
  const platform = input.platform ?? process.platform
  const allowNetwork = input.allowNetwork ?? false
  const tempDir = input.tempDir ?? os.tmpdir()
  const extraWritable = input.extraWritable ?? []
  const paths = [input.workdir, tempDir, ...extraWritable]
  if (paths.some((item) => UNSAFE_PATH_CHARS.test(item))) {
    return {
      command: input.shell,
      args: [...input.args],
      sandboxed: false,
      reason: "Sandbox path contains unsupported control characters",
    }
  }

  if (platform === "darwin") {
    if (!existsSync(SEATBELT_EXEC)) {
      return {
        command: input.shell,
        args: [...input.args],
        sandboxed: false,
        reason: `macOS sandbox-exec binary not found at ${SEATBELT_EXEC}`,
      }
    }
    const profile = seatbeltProfile({ workdir: input.workdir, extraWritable, allowNetwork, tempDir })
    return {
      command: SEATBELT_EXEC,
      args: ["-p", profile, "--", input.shell, ...input.args],
      sandboxed: true,
      backend: "seatbelt",
    }
  }

  if (platform === "linux") {
    const bwrap = Bun.which("bwrap")
    if (!bwrap) {
      return {
        command: input.shell,
        args: [...input.args],
        sandboxed: false,
        reason: "Linux bubblewrap (bwrap) binary not found in PATH",
      }
    }
    const binds = Array.from(
      new Set([
        normalizePath(input.workdir),
        ...extraWritable.map(normalizePath),
        ...worktreeGitDirs(input.workdir).map(normalizePath),
        "/tmp",
        ...(normalizePath(tempDir) !== "/tmp" ? [normalizePath(tempDir)] : []),
      ]),
    ).flatMap((dir) => ["--bind", dir, dir])
    return {
      command: bwrap,
      args: [
        "--ro-bind",
        "/",
        "/",
        ...binds,
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        ...(allowNetwork ? [] : ["--unshare-net"]),
        "--",
        input.shell,
        ...input.args,
      ],
      sandboxed: true,
      backend: "bwrap",
    }
  }

  return {
    command: input.shell,
    args: [...input.args],
    sandboxed: false,
    reason: `OS shell sandbox is not supported on platform "${platform}"`,
  }
}
