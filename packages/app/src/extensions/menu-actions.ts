import { createActionManager } from "./action-manager"
import type { MenuAction, MenuTarget, MenuTargetKind } from "./context"
import type { ExtensionInfo } from "./types"

const KNOWN_MENU_TARGETS = new Set<string>(["file", "session"])

export type MenuActionItem = {
  extensionID: string
  extensionName: string
  id: string
  title: string
  icon?: string
}

export type RunMenuInput = {
  scope: string
  extensionID: string
  id: string
  target: MenuTarget
  valid: () => boolean
}

function isWindowsAbsolute(value: string) {
  return /^[A-Za-z]:\//.test(value) || value.startsWith("//")
}

/**
 * Resolves `rawPath` to a `/`-separated path strictly inside `directory`.
 * Returns `undefined` if `rawPath` is empty, escapes `directory` (`..`), uses
 * a tilde prefix, or points to an absolute path outside `directory`.
 */
export function normalizeRelativeMenuPath(directory: string, rawPath: string): string | undefined {
  if (!directory || !rawPath) return undefined
  const dirNormalized = directory.replace(/\\/g, "/")
  const trimmedDir = dirNormalized === "/" ? "/" : dirNormalized.replace(/\/+$/, "")
  if (!trimmedDir) return undefined

  let candidate = rawPath.replace(/\\/g, "/")
  if (candidate === "~" || candidate.startsWith("~/")) return undefined

  const windowsDir = isWindowsAbsolute(trimmedDir)
  const candidateAbsolute = candidate.startsWith("/") || isWindowsAbsolute(candidate)

  if (candidateAbsolute) {
    const compareDir = windowsDir ? trimmedDir.toLowerCase() : trimmedDir
    const compareCandidate = windowsDir ? candidate.toLowerCase() : candidate
    const prefix = compareDir === "/" ? "/" : `${compareDir}/`
    if (!compareCandidate.startsWith(prefix)) return undefined
    candidate = candidate.slice(prefix.length)
  }

  const parts: string[] = []
  for (const segment of candidate.split("/")) {
    if (!segment || segment === ".") continue
    if (segment === "..") {
      if (parts.length === 0) return undefined
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  if (parts.length === 0) return undefined
  return parts.join("/")
}

export function normalizeLineNumber(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined
  const line = Math.floor(value)
  return line >= 1 ? line : undefined
}

export function menuTargetKey(target: MenuTarget): string {
  if (target.kind === "file") {
    return JSON.stringify([
      "file",
      target.directory,
      target.path,
      target.sessionID ?? "",
      target.line ?? 0,
      target.endLine ?? 0,
    ])
  }
  return JSON.stringify(["session", target.directory, target.sessionID])
}

export function freezeMenuTarget(target: MenuTarget): MenuTarget {
  if (target.kind === "file") {
    const line = normalizeLineNumber(target.line)
    const endLine = normalizeLineNumber(target.endLine)
    return Object.freeze({
      kind: "file" as const,
      directory: target.directory,
      path: target.path,
      ...(target.sessionID ? { sessionID: target.sessionID } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
    })
  }
  return Object.freeze({
    kind: "session" as const,
    directory: target.directory,
    sessionID: target.sessionID,
  })
}

export function isSessionTargetCurrent(input: {
  session: { time?: { archived?: number } } | undefined
  sessionsReady: boolean
  hadSessionRecord: boolean
}): boolean {
  if (input.session) return !input.session.time?.archived
  if (input.sessionsReady || input.hadSessionRecord) return false
  return true
}

function isMenuManifestEligible(manifest: ExtensionInfo): boolean {
  return manifest.enabled && manifest.state === "ready" && Boolean(manifest.web?.entry)
}

function extensionDisplayName(manifest: ExtensionInfo): string {
  return manifest.displayName || manifest.name || manifest.id
}

export function createMenuActionManager() {
  const { define, remove, register, activationFailed, listEntries, busy, cancel, run } = createActionManager<
    MenuAction,
    "menus"
  >("menus", "Menu action")

  function defineMenu(manifest: ExtensionInfo, hooks: { available: () => boolean; activate: () => Promise<void> }) {
    console.debug(
      `[extension-menu] define id=${manifest.id} count=${String(manifest.contributes.menus?.length ?? 0)} enabled=${String(manifest.enabled)} state=${manifest.state} hasWeb=${String(Boolean(manifest.web?.entry))}`,
    )
    define(manifest, hooks)
  }

  function removeMenu(extensionID: string) {
    console.debug(`[extension-menu] remove id=${extensionID}`)
    remove(extensionID)
  }

  function list(kind: MenuTargetKind): MenuActionItem[] {
    if (!KNOWN_MENU_TARGETS.has(kind)) return []
    const byExtension = new Map<string, { name: string; items: MenuActionItem[] }>()
    for (const { manifest, entry } of listEntries()) {
      if (!isMenuManifestEligible(manifest)) continue
      if (!Array.isArray(entry.targets) || !entry.targets.includes(kind)) continue
      const extensionName = extensionDisplayName(manifest)
      const item: MenuActionItem = {
        extensionID: manifest.id,
        extensionName,
        id: entry.id,
        title: entry.title,
        ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      }
      const group = byExtension.get(manifest.id)
      if (group) group.items.push(item)
      else byExtension.set(manifest.id, { name: extensionName, items: [item] })
    }
    const sorted = [...byExtension.entries()]
      .sort(([idA, a], [idB, b]) => {
        const byName = a.name.localeCompare(b.name)
        return byName !== 0 ? byName : idA.localeCompare(idB)
      })
      .flatMap(([, group]) => group.items)
    console.debug(`[extension-menu] list kind=${kind} count=${String(sorted.length)}`)
    return sorted
  }

  function runMenu(input: RunMenuInput) {
    const key = menuTargetKey(input.target)
    const target = freezeMenuTarget(input.target)
    console.debug(
      `[extension-menu] invoke start extension=${input.extensionID} id=${input.id} kind=${target.kind} scope=${input.scope}`,
    )
    return run(
      {
        scope: input.scope,
        key,
        extensionID: input.extensionID,
        id: input.id,
        valid: input.valid,
      },
      ({ action, signal, manifest }) => {
        if (!isMenuManifestEligible(manifest)) {
          throw new DOMException("Menu action is no longer current", "AbortError")
        }
        const declared = manifest.contributes.menus?.find((entry) => entry.id === input.id)
        if (!declared || !Array.isArray(declared.targets) || !declared.targets.includes(target.kind)) {
          throw new DOMException("Menu action target mismatch", "AbortError")
        }
        return action.run({ target, signal })
      },
    ).then(
      () => {
        console.debug(
          `[extension-menu] invoke done extension=${input.extensionID} id=${input.id} kind=${target.kind}`,
        )
      },
      (error) => {
        const name = error instanceof Error ? error.name : "unknown"
        const message = error instanceof Error ? error.message : String(error)
        if (name === "AbortError") {
          console.debug(
            `[extension-menu] invoke aborted extension=${input.extensionID} id=${input.id} kind=${target.kind}`,
          )
        } else {
          console.warn(
            `[extension-menu] invoke failed extension=${input.extensionID} id=${input.id} kind=${target.kind} error=${message}`,
          )
        }
        throw error
      },
    )
  }

  return {
    define: defineMenu,
    remove: removeMenu,
    register,
    activationFailed,
    menuActions: list,
    menuBusy: (scope: string, target: MenuTarget, extensionID: string, id: string) =>
      busy({ scope, key: menuTargetKey(target), extensionID, id }),
    cancelMenus: (scope: string, key?: string) => {
      console.debug(`[extension-menu] cancel scope=${scope} key=${key ?? "all"}`)
      cancel((call) => call.scope === scope && (key === undefined || call.key === key))
    },
    cancelAll: () => {
      console.debug("[extension-menu] cancel-all")
      cancel(() => true)
    },
    runMenu,
  }
}

export const menuActionManager = createMenuActionManager()
export const { menuActions, menuBusy, cancelMenus, runMenu } = menuActionManager
