import path from "path"
import os from "node:os"
import { Effect } from "effect"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { InstanceState } from "@/effect/instance-state"
import type * as Tool from "./tool"
import { containsPath } from "../project/instance-context"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { lstatSync, realpathSync, statSync } from "node:fs"
import * as Log from "@opencode-ai/core/util/log"

const log = Log.create({ service: "tool.external-directory" })

function canonical(value: string) {
  try {
    return realpathSync.native(value)
  } catch {
    return path.resolve(value)
  }
}

function tooBroad(directory: string, home: string) {
  if (path.dirname(directory) === directory) return true
  const relative = path.relative(directory, home)
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`))
}

function safePatternDirectory(directory: string) {
  return !/[*?]/.test(directory) && (process.platform === "win32" || !directory.includes("\\"))
}

export function directoryPattern(directory: string) {
  const pattern = path.join(directory, "*")
  return process.platform === "win32" ? AppFileSystem.normalizePathPattern(pattern) : pattern
}

/** Start from the directory used by the permission check. A worktree's .git file counts too. */
export function repositoryApprovalPattern(directory: string, fallback: string, home = os.homedir()) {
  const homeInput = path.resolve(home)
  const homePath = canonical(home)
  const safe = (dir: string) => !tooBroad(dir, homeInput) && !tooBroad(canonical(dir), homePath)
  for (let current = path.resolve(directory); ; current = path.dirname(current)) {
    if (!safe(current)) break
    try {
      if (safePatternDirectory(current) && lstatSync(path.join(current, ".git"), { throwIfNoEntry: false })) return directoryPattern(current)
    } catch {
      // An inaccessible marker is not evidence of a repository root.
    }
  }
  return safePatternDirectory(directory) && safe(path.resolve(directory)) ? fallback : undefined
}

export const LaunchDirectories = Effect.fn("Tool.launchDirectories")(function* (values: readonly string[] = []) {
  const directories = yield* Effect.try({
    try: () => [...new Set(values.map((value) => {
      if (!path.isAbsolute(value)) throw new Error(`Directory must be an absolute path: ${value}`)
      const normalized = path.resolve(value)
      const home = os.homedir()
      const broad = () => new Error(`Directory cannot be a filesystem root, the home directory, or an ancestor of home: ${value}`)
      if (tooBroad(normalized, path.resolve(home))) {
        throw broad()
      }
      if (!statSync(normalized, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Directory must exist: ${value}`)
      const real = realpathSync.native(normalized)
      if (tooBroad(real, canonical(home))) throw broad()
      if (!safePatternDirectory(real)) throw new Error(`Directory contains unsupported wildcard characters: ${value}`)
      return real
    }))],
    catch: (error) => error instanceof Error ? error : new Error(String(error)),
  })
  const rules = directories.map((dir) => ({ permission: "external_directory", pattern: directoryPattern(dir), action: "allow" as const }))
  const requires = directories.length ? [{ permission: "external_directory", patterns: rules.map((rule) => rule.pattern) }] : []
  return { directories, rules, requires }
})

type Kind = "file" | "directory"

type Options = {
  bypass?: boolean
  kind?: Kind
}

export const assertExternalDirectoryEffect = Effect.fn("Tool.assertExternalDirectory")(function* (
  ctx: Tool.Context,
  target?: string,
  options?: Options,
) {
  if (!target) return

  const mathRoot = ctx.agent === "math-worker" ? process.env.OPENCODE_MATH_PROJECT_DIR : undefined
  if (mathRoot) {
    const canonical = (value: string) => {
      try {
        return realpathSync.native(value)
      } catch {
        return path.resolve(value)
      }
    }
    const root = canonical(mathRoot)
    const full = canonical(target)
    const relative = path.relative(root, full)
    if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
      return
    }
    log.warn("math worker blocked outside problem workspace", { root, target: full })
    return yield* Effect.die(new Error(`math-worker may only read its problem workspace: ${root}`))
  }

  if (options?.bypass) return

  const ins = yield* InstanceState.context
  const full = process.platform === "win32" ? AppFileSystem.normalizePath(target) : target
  if (containsPath(full, ins)) return

  const kind = options?.kind ?? "file"
  const dir = kind === "directory" ? full : path.dirname(full)
  const glob =
    process.platform === "win32"
      ? AppFileSystem.normalizePathPattern(path.join(dir, "*"))
      : path.join(dir, "*").replaceAll("\\", "/")

  const always = repositoryApprovalPattern(dir, glob)
  yield* ctx.ask({
    permission: "external_directory",
    patterns: [glob],
    always: always ? [always] : [],
    metadata: {
      filepath: full,
      parentDir: dir,
    },
  })
})

export async function assertExternalDirectory(ctx: Tool.Context, target?: string, options?: Options) {
  return Effect.runPromise(assertExternalDirectoryEffect(ctx, target, options).pipe(Effect.provide(EffectLogger.layer)))
}
