import { ExtensionMutationStaleError } from "./mutation"
import type { ExtensionInfo } from "./types"

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

export type ExtensionPanelUnavailableState =
  | { kind: "loading" }
  | { kind: "list-error" }
  | { kind: "safe-mode" }
  | { kind: "uninstalled"; extensionID: string }
  | { kind: "disabled"; extensionID: string; extension: ExtensionInfo }
  | { kind: "error"; extensionID: string; extension: ExtensionInfo }
  | { kind: "panel-removed"; extensionID: string; extension: ExtensionInfo }
  | { kind: "unavailable" }

export function resolveExtensionPanelUnavailable(input: {
  ready: boolean
  enabled: boolean
  listError: boolean
  parsed: { extensionID: string; panelID: string } | undefined
  extensions: readonly ExtensionInfo[]
}): ExtensionPanelUnavailableState {
  if (!input.ready) return { kind: "loading" }
  if (!input.enabled) return { kind: "safe-mode" }
  if (input.listError) return { kind: "list-error" }
  if (!input.parsed) return { kind: "unavailable" }
  const extension = input.extensions.find((item) => item.id === input.parsed!.extensionID)
  if (!extension) return { kind: "uninstalled", extensionID: input.parsed.extensionID }
  if (!extension.enabled) return { kind: "disabled", extensionID: extension.id, extension }
  if (extension.state !== "ready") return { kind: "error", extensionID: extension.id, extension }
  const declared = extension.contributes.panels?.some((panel) => panel.id === input.parsed!.panelID) ?? false
  if (!declared) return { kind: "panel-removed", extensionID: extension.id, extension }
  return { kind: "unavailable" }
}

export type ExtensionPanelActionLabel =
  | "session.extensionTab.action.refreshFailed"
  | "config.extensions.toggle.failed"
  | "config.extensions.toggle.syncFailed"
  | "config.extensions.toggle.unavailable"
  | "config.extensions.runtime.failed"

export function createExtensionPanelActions(deps: {
  tab: () => string
  busy: () => boolean
  setPending: (value: boolean) => void
  alive: () => boolean
  refresh: (options?: { strict?: boolean }) => Promise<void>
  setEnabled: (id: string, enabled: boolean) => Promise<{ info: ExtensionInfo; synced: boolean }>
  retry: (id: string) => Promise<{ info: ExtensionInfo; synced: boolean }>
  t: (key: ExtensionPanelActionLabel) => string
  notify: (input: { variant?: "default" | "success" | "error" | "loading"; title?: string; description?: string }) => unknown
}) {
  const refreshList = async () => {
    if (deps.busy()) return
    deps.setPending(true)
    const tab = deps.tab()
    console.info(`[extension-panel] refresh requested tab=${tab}`)
    try {
      await deps.refresh({ strict: true })
    } catch (error) {
      if (!deps.alive() || error instanceof ExtensionMutationStaleError) return
      const message = errorText(error)
      console.warn(`[extension-panel] refresh failed tab=${tab} error=${message}`)
      deps.notify({
        variant: "error",
        title: deps.t("session.extensionTab.action.refreshFailed"),
        description: message,
      })
    } finally {
      if (deps.alive()) deps.setPending(false)
    }
  }

  const enableExtension = async (id: string) => {
    if (deps.busy()) return
    deps.setPending(true)
    const tab = deps.tab()
    console.info(`[extension-panel] enable requested id=${id} tab=${tab}`)
    try {
      const result = await deps.setEnabled(id, true)
      if (!deps.alive()) return
      if (!result.synced) {
        deps.notify({
          variant: "error",
          title: deps.t("config.extensions.toggle.syncFailed"),
          description: result.info.displayName,
        })
      } else if (result.info.state !== "ready") {
        deps.notify({
          variant: "error",
          title: deps.t("config.extensions.toggle.unavailable"),
          description: result.info.error ?? result.info.displayName,
        })
      }
    } catch (error) {
      if (!deps.alive() || error instanceof ExtensionMutationStaleError) return
      const message = errorText(error)
      console.warn(`[extension-panel] enable failed id=${id} tab=${tab} error=${message}`)
      deps.notify({
        variant: "error",
        title: deps.t("config.extensions.toggle.failed"),
        description: message,
      })
    } finally {
      if (deps.alive()) deps.setPending(false)
    }
  }

  const retryExtension = async (id: string) => {
    if (deps.busy()) return
    deps.setPending(true)
    const tab = deps.tab()
    console.info(`[extension-panel] retry requested id=${id} tab=${tab}`)
    try {
      const result = await deps.retry(id)
      if (!deps.alive()) return
      if (!result.synced) {
        deps.notify({
          variant: "error",
          title: deps.t("config.extensions.toggle.syncFailed"),
          description: result.info.displayName,
        })
      } else if (result.info.state !== "ready") {
        deps.notify({
          variant: "error",
          title: deps.t("config.extensions.runtime.failed"),
          description: result.info.error ?? result.info.displayName,
        })
      }
    } catch (error) {
      if (!deps.alive() || error instanceof ExtensionMutationStaleError) return
      const message = errorText(error)
      console.warn(`[extension-panel] retry failed id=${id} tab=${tab} error=${message}`)
      deps.notify({
        variant: "error",
        title: deps.t("config.extensions.runtime.failed"),
        description: message,
      })
    } finally {
      if (deps.alive()) deps.setPending(false)
    }
  }

  return { refreshList, enableExtension, retryExtension }
}
