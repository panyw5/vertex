import { createSignal, type Accessor, type Component } from "solid-js"
import { parseExtensionPanelTab } from "./panel-tab"
import type { Composer } from "./context"

export interface ExtensionPanelProps {
  readonly composer?: Composer
  state: Accessor<Record<string, string>>
  setState(patch: Record<string, string>): void
  close(): void
  directory: Accessor<string | undefined>
  sessionID: Accessor<string | undefined>
  readonly key?: Accessor<string | undefined>
}

// A manifest placeholder can outlive several registrations of the same component.
export function bindPanelInstance(props: ExtensionPanelProps, current: () => boolean): ExtensionPanelProps {
  const composer = props.composer
  return {
    ...props,
    composer: composer && {
      async insertText(text) {
        if (!current()) throw new DOMException("Panel registration expired", "AbortError")
        return composer.insertText(text)
      },
    },
    setState(patch) {
      if (current()) props.setState(patch)
    },
    close() {
      if (current()) props.close()
    },
  }
}

export type ExtensionPanelEntry = {
  extensionID: string
  id: string
  title: string | Accessor<string>
  // Host icon name, or an asset URL (anything containing ":" or "/").
  icon?: string
  component: Component<ExtensionPanelProps>
}

const panelKey = (extensionID: string, panelID: string) => `${extensionID}/${panelID}`

// Module-level so registrations survive session page remounts; entries are
// removed only through the disposer returned by registerExtensionPanel. A plain
// signal over an immutable Map keeps entries (and their components) unproxied.
const [panels, setPanels] = createSignal<ReadonlyMap<string, ExtensionPanelEntry>>(new Map())

export function registerExtensionPanel(entry: ExtensionPanelEntry) {
  const key = panelKey(entry.extensionID, entry.id)
  if (panels().has(key)) console.warn(`[extension-panel] replacing panel key=${key}`)
  setPanels((current) => new Map(current).set(key, entry))
  return () => {
    if (panels().get(key) !== entry) return
    setPanels((current) => {
      const next = new Map(current)
      next.delete(key)
      return next
    })
  }
}

export function getExtensionPanel(extensionID: string, panelID: string): ExtensionPanelEntry | undefined {
  return panels().get(panelKey(extensionID, panelID))
}

export function extensionPanelTitle(entry: ExtensionPanelEntry) {
  return typeof entry.title === "function" ? entry.title() : entry.title
}

// The layout's session key includes the workspace. Preserve the full tab
// address so historical query-seeded tabs remain distinct from canonical tabs.
export function extensionPanelScope(server: string, sessionKey: string) {
  return JSON.stringify([server, sessionKey])
}

const instanceKey = (scope: string, tab: string) => JSON.stringify([scope, tab])

type PanelState = { extensionID: string; value: Record<string, string> }
const [panelState, setPanelState] = createSignal<ReadonlyMap<string, PanelState>>(new Map())

export function getExtensionPanelState(scope: string, tab: string): Record<string, string> | undefined {
  return panelState().get(instanceKey(scope, tab))?.value
}

export function patchExtensionPanelState(scope: string, tab: string, patch: Record<string, string>) {
  const parsed = parseExtensionPanelTab(tab)
  if (!parsed) return
  const key = instanceKey(scope, tab)
  setPanelState((current) => {
    const previous = current.get(key)?.value ?? parsed.state
    if (Object.keys(patch).every((name) => Object.hasOwn(previous, name) && previous[name] === patch[name])) {
      return current
    }
    return new Map(current).set(key, { extensionID: parsed.extensionID, value: { ...previous, ...patch } })
  })
}

// Drops every stored entry whose tab belongs to the extension. Called when the
// extension is deactivated, disabled or uninstalled so its panels reopen with
// fresh, query-seeded state instead of data from a previous lifecycle.
export function evictExtensionPanelState(extensionID: string) {
  const current = panelState()
  const next = new Map(current)
  for (const [key, entry] of current) {
    if (entry.extensionID === extensionID) next.delete(key)
  }
  const count = current.size - next.size
  if (count) setPanelState(next)
  console.debug(`[extension-panel] panel state evicted id=${extensionID} count=${count}`)
  return count
}

// Drops the stored state of a single closed tab. Multi-instance panels use
// distinct tab values (`?key=`), so only the closed instance is evicted.
export function evictExtensionPanelTab(scope: string, tab: string) {
  const key = instanceKey(scope, tab)
  const current = panelState()
  const entry = current.get(key)
  if (!entry) return 0
  const next = new Map(current)
  next.delete(key)
  setPanelState(next)
  console.debug(`[extension-panel] panel state evicted id=${entry.extensionID} count=1`)
  return 1
}
