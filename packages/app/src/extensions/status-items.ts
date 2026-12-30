import { createSignal } from "solid-js"
import {
  extensionCommandID,
  type ExtensionCommandSource,
  type StatusItemContribution,
  type StatusItemHandle,
  type StatusItemState,
  type StatusItemTone,
} from "./context"
import type { ExtensionInfo } from "./types"

export const STATUS_ITEM_TEXT_MAX = 24
export const STATUS_ITEM_TOOLTIP_MAX = 500
export const STATUS_ITEM_MAX_VISIBLE = 6

const VALID_TONES = new Set<StatusItemTone>(["neutral", "info", "success", "warning", "error"])

export type StatusItemEntry = {
  readonly key: string
  readonly extensionID: string
  readonly extensionName: string
  readonly id: string
  readonly title: string
  readonly icon?: string
  readonly commandID?: string
  readonly order: number
  readonly text: string
  readonly tooltip?: string
  readonly tone: StatusItemTone
}

type RecordEntry = {
  extensionID: string
  extensionName: string
  id: string
  title: string
  icon?: string
  commandID?: string
  order: number
  valid: () => boolean
  disposed: boolean
  updated: boolean
  text: string
  tooltip?: string
  tone: StatusItemTone
  visible: boolean
}

export function truncateChars(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length > max ? chars.slice(0, max).join("") : value
}

export function normalizeStatusItemTone(value: unknown, extensionID: string, id: string): StatusItemTone {
  if (value === undefined) return "neutral"
  if (typeof value === "string" && VALID_TONES.has(value as StatusItemTone)) {
    return value as StatusItemTone
  }
  console.debug(
    `[extension-status-items] invalid tone fallback=neutral extension=${extensionID} id=${id} tone=${String(value)}`,
  )
  return "neutral"
}

export function normalizeStatusItemState(
  raw: StatusItemState | undefined,
  extensionID: string,
  id: string,
): { text: string; tooltip?: string; tone: StatusItemTone; visible: boolean } {
  const rawText = typeof raw?.text === "string" ? raw.text.trim() : ""
  const text = truncateChars(rawText, STATUS_ITEM_TEXT_MAX)
  if (Array.from(rawText).length > STATUS_ITEM_TEXT_MAX) {
    console.debug(
      `[extension-status-items] truncate text extension=${extensionID} id=${id} max=${String(STATUS_ITEM_TEXT_MAX)}`,
    )
  }

  const rawTooltip = typeof raw?.tooltip === "string" ? raw.tooltip.replace(/\r\n/g, "\n").trim() : ""
  const tooltip = rawTooltip ? truncateChars(rawTooltip, STATUS_ITEM_TOOLTIP_MAX) : undefined
  if (rawTooltip && Array.from(rawTooltip).length > STATUS_ITEM_TOOLTIP_MAX) {
    console.debug(
      `[extension-status-items] truncate tooltip extension=${extensionID} id=${id} max=${String(STATUS_ITEM_TOOLTIP_MAX)}`,
    )
  }

  const tone = normalizeStatusItemTone(raw?.tone, extensionID, id)
  const visible = raw?.visible !== false && text.length > 0
  return { text, tooltip, tone, visible }
}

export function statusItemToneDotClass(tone: StatusItemTone): string | undefined {
  switch (tone) {
    case "info":
      return "bg-icon-info-base"
    case "success":
      return "bg-icon-success-base"
    case "warning":
      return "bg-icon-warning-base"
    case "error":
      return "bg-icon-critical-base"
    case "neutral":
      return undefined
  }
}

export function invokeStatusItemCommand(
  item: Pick<StatusItemEntry, "extensionID" | "id" | "commandID">,
  trigger: (id: string, source?: ExtensionCommandSource) => void,
): boolean {
  if (!item.commandID) {
    console.debug(`[extension-status-items] click ignored no-command extension=${item.extensionID} id=${item.id}`)
    return false
  }
  console.debug(
    `[extension-status-items] click trigger extension=${item.extensionID} id=${item.id} command=${item.commandID} source=status`,
  )
  trigger(item.commandID, "status")
  return true
}

function extensionDisplayName(manifest: ExtensionInfo): string {
  return manifest.displayName || manifest.name || manifest.id
}

export function createStatusItemManager() {
  const registrations = new Map<string, Map<string, RecordEntry>>()
  const [revision, setRevision] = createSignal(0)
  let lastOverflowKey = ""
  const changed = () => setRevision((value) => value + 1)

  function register(
    manifest: ExtensionInfo,
    contribution: StatusItemContribution,
    valid: () => boolean,
  ): StatusItemHandle {
    const id = typeof contribution?.id === "string" ? contribution.id : ""
    const declaredList = manifest.contributes.statusItems ?? []
    const order = declaredList.findIndex((item) => item.id === id)
    if (!id || order === -1) {
      console.debug(`[extension-status-items] reject undeclared extension=${manifest.id} id=${id || "empty"}`)
      throw new Error(`Extension registered undeclared status item: ${id}`)
    }
    const declared = declaredList[order]!
    let map = registrations.get(manifest.id)
    const existing = map?.get(id)
    if (existing && !existing.disposed && existing.valid()) {
      console.debug(`[extension-status-items] reject duplicate extension=${manifest.id} id=${id}`)
      throw new Error(`Duplicate status item: ${manifest.id}/${id}`)
    }
    if (!map) {
      map = new Map()
      registrations.set(manifest.id, map)
    }

    const commandID =
      typeof declared.command === "string" && declared.command
        ? extensionCommandID(manifest.id, declared.command)
        : undefined
    const entry: RecordEntry = {
      extensionID: manifest.id,
      extensionName: extensionDisplayName(manifest),
      id,
      title: declared.title,
      icon: declared.icon,
      commandID,
      order,
      valid,
      disposed: false,
      updated: false,
      text: "",
      tooltip: undefined,
      tone: "neutral",
      visible: false,
    }
    map.set(id, entry)
    console.debug(
      `[extension-status-items] register extension=${manifest.id} id=${id} command=${commandID ?? "none"} order=${String(order)}`,
    )
    changed()

    const isCurrent = () =>
      !entry.disposed && entry.valid() && registrations.get(manifest.id)?.get(id) === entry

    return {
      update(state: StatusItemState) {
        if (!isCurrent()) {
          console.debug(`[extension-status-items] ignore stale update extension=${manifest.id} id=${id}`)
          return
        }
        const normalized = normalizeStatusItemState(state, manifest.id, id)
        const same =
          entry.updated &&
          entry.text === normalized.text &&
          entry.tooltip === normalized.tooltip &&
          entry.tone === normalized.tone &&
          entry.visible === normalized.visible
        entry.updated = true
        entry.text = normalized.text
        entry.tooltip = normalized.tooltip
        entry.tone = normalized.tone
        entry.visible = normalized.visible
        if (same) return
        console.debug(
          `[extension-status-items] update extension=${manifest.id} id=${id} visible=${String(entry.visible)} tone=${entry.tone} textLen=${String(entry.text.length)}`,
        )
        changed()
      },
      dispose() {
        if (entry.disposed) return
        entry.disposed = true
        const currentMap = registrations.get(manifest.id)
        if (currentMap?.get(id) === entry) {
          currentMap.delete(id)
          if (currentMap.size === 0) registrations.delete(manifest.id)
          console.debug(`[extension-status-items] dispose extension=${manifest.id} id=${id}`)
          changed()
        }
      },
    }
  }

  function remove(extensionID: string) {
    const map = registrations.get(extensionID)
    if (!map) return
    const count = map.size
    for (const entry of map.values()) entry.disposed = true
    registrations.delete(extensionID)
    console.debug(`[extension-status-items] remove extension=${extensionID} count=${String(count)}`)
    changed()
  }

  function activationFailed(extensionID: string) {
    console.debug(`[extension-status-items] activation-failed extension=${extensionID}`)
    remove(extensionID)
  }

  function clearAll() {
    if (registrations.size === 0) return
    let count = 0
    for (const map of registrations.values()) {
      count += map.size
      for (const entry of map.values()) entry.disposed = true
    }
    registrations.clear()
    lastOverflowKey = ""
    console.debug(`[extension-status-items] clear-all count=${String(count)}`)
    changed()
  }

  function list(): StatusItemEntry[] {
    revision()
    const visible: StatusItemEntry[] = []
    for (const map of registrations.values()) {
      for (const entry of map.values()) {
        if (entry.disposed || !entry.valid() || !entry.updated || !entry.visible || !entry.text) continue
        visible.push({
          key: `${entry.extensionID}/${entry.id}`,
          extensionID: entry.extensionID,
          extensionName: entry.extensionName,
          id: entry.id,
          title: entry.title,
          ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
          ...(entry.commandID !== undefined ? { commandID: entry.commandID } : {}),
          order: entry.order,
          text: entry.text,
          ...(entry.tooltip !== undefined ? { tooltip: entry.tooltip } : {}),
          tone: entry.tone,
        })
      }
    }
    visible.sort((a, b) => {
      const byName = a.extensionName.localeCompare(b.extensionName)
      if (byName !== 0) return byName
      const byExtension = a.extensionID.localeCompare(b.extensionID)
      if (byExtension !== 0) return byExtension
      return a.order - b.order
    })
    if (visible.length > STATUS_ITEM_MAX_VISIBLE) {
      const dropped = visible.slice(STATUS_ITEM_MAX_VISIBLE)
      const overflowKey = dropped.map((item) => item.key).join(",")
      if (overflowKey !== lastOverflowKey) {
        lastOverflowKey = overflowKey
        console.warn(
          `[extension-status-items] limit exceeded max=${String(STATUS_ITEM_MAX_VISIBLE)} total=${String(visible.length)} hidden=${overflowKey}`,
        )
      }
      return visible.slice(0, STATUS_ITEM_MAX_VISIBLE)
    }
    lastOverflowKey = ""
    return visible
  }

  return {
    register,
    remove,
    activationFailed,
    clearAll,
    statusItems: list,
  }
}

export const statusItemManager = createStatusItemManager()
export const { statusItems } = statusItemManager
