import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import type { ExtraAgentInfo } from "@/context/platform"
import type { useLanguage } from "@/context/language"
import { AgentStatusCard, AgentStatusGrid } from "./agent-status-card"

type ExportResult = { path: string; incomplete: boolean }

/** Stable version-card slots remain mounted before and during local requests. */
export function ExtraAgentInfoCard(props: {
  info?: ExtraAgentInfo
  loading?: boolean
  error?: string
  t: ReturnType<typeof useLanguage>["t"]
}) {
  const value = (input?: string) =>
    input?.trim() || props.t(props.loading && !props.info ? "common.loading" : "config.claws.info.unknown")
  // This temporary desktop-only action stays with the legacy settings surface.
  const api = typeof window === "undefined" ? undefined : (window as Window & {
    api?: { exportExtraAgentData?: () => Promise<ExportResult | null> }
  }).api
  const [state, setState] = createStore<{ pending: boolean; failed: boolean; result?: ExportResult }>({
    pending: false,
    failed: false,
  })
  const exportData = async () => {
    if (!api?.exportExtraAgentData || state.pending) return
    setState({ pending: true, failed: false, result: undefined })
    try {
      const result = await api.exportExtraAgentData()
      if (result) setState("result", result)
    } catch {
      setState("failed", true)
    } finally {
      setState("pending", false)
    }
  }
  return (
    <div
      class="@container rounded-2xl border border-border-weak-base bg-surface-base p-4"
      data-section="extra-agent-status"
      aria-busy={!!props.loading}
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="text-13-medium text-text-strong">{props.t("config.claws.info.title")}</div>
        <div
          class="inline-flex items-center gap-1.5 text-12-regular text-text-weak"
          classList={{ invisible: !props.loading }}
          aria-hidden={!props.loading}
          title={props.t("config.claws.info.refreshing")}
        >
          <Icon name="refresh" size="small" classList={{ "animate-spin": props.loading }} />
          <span>{props.t("config.claws.info.loading")}</span>
        </div>
      </div>
      <AgentStatusGrid class="mt-4">
        <AgentStatusCard
          kind="local-version"
          icon="terminal"
          tone="neutral"
          title={props.t("config.claws.info.localVersion")}
          value={value(props.info?.localVersion)}
        />
        <AgentStatusCard
          kind="latest-version"
          icon="download"
          tone="neutral"
          title={props.t("config.claws.info.latestVersion")}
          value={value(props.info?.latestVersion)}
        />
      </AgentStatusGrid>
      <Show when={api?.exportExtraAgentData}>
        <div class="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border-weak-base pt-3">
          <span class="text-12-regular text-text-weak">{props.t("config.claws.export.hint")}</span>
          <Button type="button" variant="secondary" icon="download" disabled={state.pending} onClick={exportData}>
            {props.t(state.pending ? "config.claws.export.running" : "config.claws.export.action")}
          </Button>
        </div>
        <Show when={state.result}>
          {(result) => (
            <div role="status" class="mt-2 break-words text-12-regular text-text-weak">
              <div>{props.t("config.claws.export.saved", { path: result().path })}</div>
              <Show when={result().incomplete}>{props.t("config.claws.export.partial")}</Show>
            </div>
          )}
        </Show>
        <Show when={state.failed}>
          <div role="alert" class="mt-2 text-12-regular text-text-danger-base">
            {props.t("config.claws.export.failed")}
          </div>
        </Show>
      </Show>
      <Show when={props.error || props.info?.error}>
        {(error) => (
          <div role="alert" class="mt-3 break-words text-12-regular text-text-danger-base">
            {error()}
          </div>
        )}
      </Show>
    </div>
  )
}
