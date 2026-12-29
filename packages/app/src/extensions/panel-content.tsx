import { ErrorBoundary, Match, Show, Switch, createMemo, createSignal, onCleanup, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Tabs } from "@opencode-ai/ui/tabs"
import { Icon, type IconName } from "@opencode-ai/ui/icon"
import { Button } from "@opencode-ai/ui/button"
import { Mark } from "@opencode-ai/ui/logo"
import { Spinner } from "@opencode-ai/ui/spinner"
import { showToast } from "@opencode-ai/ui/toast"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { useSessionLayout } from "@/pages/session/session-layout"
import { useExtensionHost } from "./host"
import { requestExtensionDisable } from "./mount"
import { markExtensionFailure } from "./safe-mode"
import {
  extensionPanelScope,
  extensionPanelTitle,
  getExtensionPanel,
  getExtensionPanelState,
  patchExtensionPanelState,
  type ExtensionPanelProps,
} from "./panel-registry"
import { parseExtensionPanelTab } from "./panel-tab"
import { composerTargets } from "./composer-target"
import {
  createExtensionPanelActions,
  resolveExtensionPanelUnavailable,
  type ExtensionPanelActionLabel,
  type ExtensionPanelUnavailableState,
} from "./panel-unavailable"
import type { ExtensionInfo } from "./types"

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

export function ExtensionPanelIcon(props: { icon?: string; class?: string }): JSX.Element {
  const asset = () => !!props.icon && /[:/]/.test(props.icon)
  return (
    <Show
      when={asset()}
      fallback={<Icon name={(props.icon ?? "layout-right") as IconName} size="small" class={props.class} />}
    >
      <img src={props.icon} alt="" class={`size-4 shrink-0 ${props.class ?? ""}`} />
    </Show>
  )
}

export function ExtensionPanelVisual(props: { tab: string }): JSX.Element {
  const parsed = createMemo(() => parseExtensionPanelTab(props.tab))
  const entry = createMemo(() => {
    const value = parsed()
    if (!value) return
    return getExtensionPanel(value.extensionID, value.panelID)
  })
  const title = createMemo(() => {
    const value = entry()
    if (value) return extensionPanelTitle(value)
    return parsed()?.panelID ?? props.tab
  })
  return (
    <div class="flex items-center gap-x-1.5 min-w-0" data-extension={parsed()?.extensionID}>
      <ExtensionPanelIcon icon={entry()?.icon} class="shrink-0" />
      <span class="truncate text-12-medium">{title()}</span>
    </div>
  )
}

type ExtensionPanelLabel =
  | ExtensionPanelActionLabel
  | "session.extensionTab.loading.title"
  | "session.extensionTab.loading.description"
  | "session.extensionTab.listError.title"
  | "session.extensionTab.listError.description"
  | "session.extensionTab.safeMode.title"
  | "session.extensionTab.safeMode.description"
  | "session.extensionTab.uninstalled.title"
  | "session.extensionTab.uninstalled.description"
  | "session.extensionTab.disabled.title"
  | "session.extensionTab.disabled.description"
  | "session.extensionTab.failed.title"
  | "session.extensionTab.failed.description"
  | "session.extensionTab.panelRemoved.title"
  | "session.extensionTab.panelRemoved.description"
  | "session.extensionTab.unavailable.title"
  | "session.extensionTab.unavailable.description"
  | "session.extensionTab.action.close"
  | "session.extensionTab.action.enable"
  | "session.extensionTab.action.retry"

export function ExtensionPanelUnavailable(props: {
  tab: string
  state: ExtensionPanelUnavailableState
  mutating?: boolean
  refresh: (options?: { strict?: boolean }) => Promise<void>
  setEnabled: (id: string, enabled: boolean) => Promise<{ info: ExtensionInfo; synced: boolean }>
  retry: (id: string) => Promise<{ info: ExtensionInfo; synced: boolean }>
  close: () => void
  t: (key: ExtensionPanelLabel) => string
  notify?: typeof showToast
}): JSX.Element {
  const [pending, setPending] = createSignal(false)
  let alive = true
  onCleanup(() => {
    alive = false
  })
  const busy = () => pending() || !!props.mutating
  const { refreshList, enableExtension, retryExtension } = createExtensionPanelActions({
    tab: () => props.tab,
    busy,
    setPending,
    alive: () => alive,
    refresh: (options) => props.refresh(options),
    setEnabled: (id, enabled) => props.setEnabled(id, enabled),
    retry: (id) => props.retry(id),
    t: (key) => props.t(key),
    notify: (input) => (props.notify ?? showToast)(input),
  })

  const title = () => {
    switch (props.state.kind) {
      case "loading":
        return props.t("session.extensionTab.loading.title")
      case "list-error":
        return props.t("session.extensionTab.listError.title")
      case "safe-mode":
        return props.t("session.extensionTab.safeMode.title")
      case "uninstalled":
        return props.t("session.extensionTab.uninstalled.title")
      case "disabled":
        return props.t("session.extensionTab.disabled.title")
      case "error":
        return props.t("session.extensionTab.failed.title")
      case "panel-removed":
        return props.t("session.extensionTab.panelRemoved.title")
      default:
        return props.t("session.extensionTab.unavailable.title")
    }
  }

  const description = () => {
    switch (props.state.kind) {
      case "loading":
        return props.t("session.extensionTab.loading.description")
      case "list-error":
        return props.t("session.extensionTab.listError.description")
      case "safe-mode":
        return props.t("session.extensionTab.safeMode.description")
      case "uninstalled":
        return props.t("session.extensionTab.uninstalled.description")
      case "disabled":
        return props.t("session.extensionTab.disabled.description")
      case "error":
        return props.t("session.extensionTab.failed.description")
      case "panel-removed":
        return props.t("session.extensionTab.panelRemoved.description")
      default:
        return props.t("session.extensionTab.unavailable.description")
    }
  }

  const detail = () =>
    props.state.kind === "error" ? (props.state.extension.error ?? props.state.extension.server?.error) : undefined

  return (
    <div class="relative pt-2 h-full min-h-0 overflow-hidden" data-panel-unavailable={props.state.kind}>
      <div class="h-full px-6 pb-42 -mt-4 flex flex-col items-center justify-center text-center gap-6">
        <Show when={props.state.kind === "loading"} fallback={<Mark class="w-14 opacity-10" />}>
          <Spinner class="size-5 text-text-weak" />
        </Show>
        <div class="flex flex-col gap-1 max-w-72">
          <div class="text-14-medium text-text-strong" data-panel-unavailable-title>
            {title()}
          </div>
          <div class="text-13-regular text-text-weak" data-panel-unavailable-description>
            {description()}
          </div>
          <Show when={detail()}>
            {(message) => (
              <div class="mt-1 text-12-regular text-text-danger-base break-words" data-panel-unavailable-detail>
                {message()}
              </div>
            )}
          </Show>
        </div>
        <Switch>
          <Match when={props.state.kind === "list-error"}>
            <div class="flex items-center justify-center gap-2">
              <Button
                variant="secondary"
                size="small"
                data-action="extension-panel-retry-list"
                disabled={busy()}
                onClick={() => void refreshList()}
              >
                {props.t("session.extensionTab.action.retry")}
              </Button>
            </div>
          </Match>
          <Match when={props.state.kind === "disabled" ? props.state : undefined}>
            {(state) => (
              <div class="flex items-center justify-center gap-2">
                <Button
                  variant="primary"
                  size="small"
                  data-action="extension-panel-enable"
                  disabled={busy()}
                  onClick={() => void enableExtension(state().extensionID)}
                >
                  {props.t("session.extensionTab.action.enable")}
                </Button>
                <Button variant="secondary" size="small" data-action="extension-panel-close" onClick={props.close}>
                  {props.t("session.extensionTab.action.close")}
                </Button>
              </div>
            )}
          </Match>
          <Match when={props.state.kind === "error" ? props.state : undefined}>
            {(state) => (
              <div class="flex items-center justify-center gap-2">
                <Button
                  variant="primary"
                  size="small"
                  data-action="extension-panel-retry"
                  disabled={busy()}
                  onClick={() => void retryExtension(state().extensionID)}
                >
                  {props.t("session.extensionTab.action.retry")}
                </Button>
                <Button variant="secondary" size="small" data-action="extension-panel-close" onClick={props.close}>
                  {props.t("session.extensionTab.action.close")}
                </Button>
              </div>
            )}
          </Match>
          <Match
            when={
              props.state.kind === "uninstalled" ||
              props.state.kind === "panel-removed" ||
              props.state.kind === "unavailable"
            }
          >
            <div class="flex items-center justify-center gap-2">
              <Button variant="secondary" size="small" data-action="extension-panel-close" onClick={props.close}>
                {props.t("session.extensionTab.action.close")}
              </Button>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  )
}

export function ExtensionPanelContent(props: { tab: string; scope: string }): JSX.Element {
  const language = useLanguage()
  const sdk = useSDK()
  const server = useServer()
  const host = useExtensionHost()
  const { params, sessionKey, tabs } = useSessionLayout()
  const parsed = createMemo(() => parseExtensionPanelTab(props.tab))
  const entry = createMemo(() => {
    const value = parsed()
    if (!value) return
    return getExtensionPanel(value.extensionID, value.panelID)
  })
  const unavailable = createMemo(() =>
    resolveExtensionPanelUnavailable({
      ready: host.ready(),
      enabled: host.enabled(),
      listError: host.listError?.() ?? false,
      parsed: parsed(),
      extensions: host.extensions(),
    }),
  )

  return (
    <Tabs.Content value={props.tab} class="relative h-full">
      <Show
        when={entry()}
        keyed
        fallback={
          <ExtensionPanelUnavailable
            tab={props.tab}
            state={unavailable()}
            mutating={parsed() ? host.mutating(parsed()!.extensionID) : false}
            refresh={host.refresh}
            setEnabled={host.setEnabled}
            retry={host.retry}
            close={() => tabs().close(props.tab)}
            t={(key) => language.t(key)}
          />
        }
      >
        {(value) => {
          const { tab, scope } = props
          const initial = parsed()
          const directory = sdk.directory
          const sessionID = params.id
          const empty = initial?.state ?? {}
          let disposed = false
          onCleanup(() => (disposed = true))
          const isCurrent = () =>
            !disposed &&
            entry() === value &&
            scope === extensionPanelScope(server.key, sessionKey()) &&
            tabs().all().includes(tab)
          const panelProps: ExtensionPanelProps = {
            composer: {
              async insertText(text) {
                if (!isCurrent() || tabs().active() !== tab || sdk.directory !== directory || params.id !== sessionID) {
                  throw new DOMException("Panel no longer active", "AbortError")
                }
                composerTargets.capture(scope)(text)
              },
            },
            state: createMemo(() => getExtensionPanelState(scope, tab) ?? empty),
            setState(patch) {
              if (isCurrent()) patchExtensionPanelState(scope, tab, patch)
            },
            close() {
              if (isCurrent()) tabs().close(tab)
            },
            directory: () => directory,
            sessionID: () => sessionID,
            key: () => initial?.key,
          }

          return (
            <div data-extension={value.extensionID} class="oc-extension-root relative h-full min-h-0 overflow-hidden">
              <ErrorBoundary
                fallback={(error, reset) => {
                  const extensionID = value.extensionID
                  console.error(`[extension-panel] render failed extension=${extensionID} panel=${value.id}`)
                  markExtensionFailure()
                  return (
                    <div class="h-full px-6 flex flex-col items-center justify-center text-center gap-3">
                      <div class="text-13-regular text-text-weak break-words max-w-96">{errorText(error)}</div>
                      <div class="flex items-center justify-center gap-2">
                        <Button variant="secondary" size="small" onClick={reset}>
                          {language.t("ui.presentation.retry")}
                        </Button>
                        <Button
                          variant="secondary"
                          size="small"
                          onClick={() =>
                            void requestExtensionDisable({
                              id: extensionID,
                              surface: `panel:${value.id}`,
                              setEnabled: host.setEnabled,
                            })
                          }
                        >
                          {language.t("session.extensionTab.disable")}
                        </Button>
                      </div>
                    </div>
                  )
                }}
              >
                <Dynamic component={value.component} {...panelProps} />
              </ErrorBoundary>
            </div>
          )
        }}
      </Show>
    </Tabs.Content>
  )
}
