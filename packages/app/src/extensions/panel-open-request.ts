import { batch } from "solid-js"
import { getExtensionPanel, patchExtensionPanelState } from "./panel-registry"
import { extensionPanelTab, parseExtensionPanelTab } from "./panel-tab"

export type PanelOpenOptions = { key: string; state?: Record<string, string> }

function namedError(name: string, message: string) {
  return Object.assign(new Error(message), { name })
}

function invalidPanel() {
  return namedError("InvalidPanelError", "Invalid extension panel or options")
}

export function openSessionExtensionPanel(input: {
  extensionID: string
  id: string
  options: PanelOpenOptions
  scope: string
  available: boolean
  selectTab: (tab: string) => void
  reveal: () => void
}) {
  const { extensionID, id, options } = input
  if (!options || typeof options.key !== "string" || !options.key || !getExtensionPanel(extensionID, id)) {
    throw invalidPanel()
  }
  const state = options.state
  if (state !== undefined) {
    if (state === null || typeof state !== "object") throw invalidPanel()
    const prototype = Object.getPrototypeOf(state)
    if (prototype !== null && prototype !== Object.prototype) throw invalidPanel()
  }
  const patch = state === undefined ? undefined : { ...state }
  if (patch && Object.values(patch).some((value) => typeof value !== "string")) throw invalidPanel()

  let tab: string
  try {
    tab = extensionPanelTab({ extensionID, panelID: id, key: options.key })
  } catch {
    throw invalidPanel()
  }
  // URLSearchParams replaces unpaired surrogates, which would alias another key.
  if (parseExtensionPanelTab(tab)?.key !== options.key) throw invalidPanel()
  if (!input.available) {
    throw namedError("PanelUnavailableError", "This layout cannot display session panels")
  }

  batch(() => {
    if (patch) patchExtensionPanelState(input.scope, tab, patch)
    input.selectTab(tab)
    input.reveal()
  })
  console.debug(`[extension-panel] opened extension=${extensionID} panel=${id}`)
  return tab
}
