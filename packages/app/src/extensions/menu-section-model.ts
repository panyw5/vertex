import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createRoot } from "solid-js"
import type { MenuTarget } from "./context"
import { cancelMenus, menuTargetKey, runMenu, type MenuActionItem, type RunMenuInput } from "./menu-actions"

export type ExtensionMenuGroup = {
  extensionID: string
  extensionName: string
  items: MenuActionItem[]
}

export type ExtensionMenuNode =
  | { kind: "item"; item: MenuActionItem }
  | { kind: "submenu"; extensionID: string; extensionName: string; items: MenuActionItem[] }

export type ExtensionMenuSnapshot = {
  scope: string
  target: MenuTarget
  /** Checks whether the captured target still exists. */
  valid?: () => boolean
  /**
   * Factory run inside a detached reactive root at selection time.
   * Use when the staleness check allocates Solid memos (e.g. `layout.tabs(key)`).
   */
  createValid?: () => () => boolean
}

export function groupExtensionMenuItems(items: readonly MenuActionItem[]): ExtensionMenuGroup[] {
  const byExtension = new Map<string, ExtensionMenuGroup>()
  for (const item of items) {
    const existing = byExtension.get(item.extensionID)
    if (existing) {
      existing.items.push(item)
      continue
    }
    byExtension.set(item.extensionID, {
      extensionID: item.extensionID,
      extensionName: item.extensionName,
      items: [item],
    })
  }
  return [...byExtension.values()].sort((a, b) => {
    const byName = a.extensionName.localeCompare(b.extensionName)
    return byName !== 0 ? byName : a.extensionID.localeCompare(b.extensionID)
  })
}

/**
 * Builds the flat/submenu node list for the "Extensions" section.
 * Returns `[]` when there is no valid snapshot or no items, so callers render
 * neither the separator nor the group.
 */
export function buildExtensionMenuNodes(
  items: readonly MenuActionItem[],
  hasSnapshot: boolean,
): ExtensionMenuNode[] {
  if (!hasSnapshot || items.length === 0) return []
  return groupExtensionMenuItems(items).map((group) =>
    group.items.length >= 2
      ? {
          kind: "submenu" as const,
          extensionID: group.extensionID,
          extensionName: group.extensionName,
          items: group.items,
        }
      : {
          kind: "item" as const,
          item: group.items[0]!,
        },
  )
}

export type InvokeExtensionMenuDeps = {
  run?: (input: RunMenuInput) => Promise<void>
  cancel?: (scope: string, key?: string) => void
  toast?: (input: { variant: "error"; title: string; description: string }) => unknown
  failedMessage: () => string
}

/**
 * Invokes a selected menu item in a detached Solid root so closing the Kobalte
 * menu (and unmounting its content) never cancels in-flight activation or execution.
 */
export function invokeExtensionMenuItem(
  item: MenuActionItem,
  snapshot: ExtensionMenuSnapshot | undefined,
  deps: InvokeExtensionMenuDeps,
): Promise<void> {
  if (!snapshot) {
    console.debug(`[extension-menu] select skipped reason=no-snapshot extension=${item.extensionID} id=${item.id}`)
    return Promise.resolve()
  }
  const run = deps.run ?? runMenu
  const cancel = deps.cancel ?? cancelMenus
  const toast = deps.toast ?? showToast
  const key = menuTargetKey(snapshot.target)

  let disposeRoot = () => {}
  let watching = false
  const isValid = createRoot((dispose) => {
    disposeRoot = dispose
    const check = snapshot.createValid ? snapshot.createValid() : (snapshot.valid ?? (() => true))
    createEffect(() => {
      const current = check()
      if (!watching) return
      if (!current) {
        console.debug(
          `[extension-menu] target invalidated mid-flight extension=${item.extensionID} id=${item.id} scope=${snapshot.scope}`,
        )
        cancel(snapshot.scope, key)
      }
    })
    return check
  })

  if (!isValid()) {
    console.debug(
      `[extension-menu] select skipped reason=stale-target extension=${item.extensionID} id=${item.id} scope=${snapshot.scope}`,
    )
    disposeRoot()
    return Promise.resolve()
  }

  watching = true
  console.debug(
    `[extension-menu] select accepted extension=${item.extensionID} id=${item.id} kind=${snapshot.target.kind} scope=${snapshot.scope}`,
  )

  return run({
    scope: snapshot.scope,
    extensionID: item.extensionID,
    id: item.id,
    target: snapshot.target,
    valid: isValid,
  })
    .catch((error: unknown) => {
      const name = error instanceof Error ? error.name : "unknown"
      if (name === "AbortError" || !isValid()) {
        console.debug(
          `[extension-menu] error suppressed reason=${name === "AbortError" ? "aborted" : "stale"} extension=${item.extensionID} id=${item.id}`,
        )
        return
      }
      const message = error instanceof Error ? error.message : String(error)
      console.warn(`[extension-menu] toast error extension=${item.extensionID} id=${item.id} error=${message}`)
      toast({
        variant: "error",
        title: item.title,
        description: deps.failedMessage(),
      })
    })
    .finally(() => {
      watching = false
      disposeRoot()
    })
}
