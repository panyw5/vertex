import { createUniqueId, For, Match, Show, Switch } from "solid-js"
import { useOpenAssistant } from "./open"
import { Button } from "@opencode-ai/ui/button"
import { AssistantSessions } from "./sessions"
import { SegmentedControl } from "@opencode-ai/ui/segmented-control"
import { useLanguage } from "@/context/language"
import { assistantPanels } from "@/context/assistant/panels"
import { useAssistantWork, useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { isPastAssistantSession } from "@/context/assistant/reducers"
import { AssistantError, useAction } from "./controls"
import { AssistantDetails } from "./details"
import { AssistantMemory } from "./memory"
import { WorkCard } from "./work-card"

type Api = ReturnType<typeof createAssistantApi>

export function AssistantPastSessionNotice(props: { assistant: Assistant; api: Api; sessionID: string }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const open = useOpenAssistant()
  const action = useAction()
  const past = () => isPastAssistantSession(props.assistant, props.sessionID)
  const activate = () => void action.run(async () => {
    const { api, assistant: { id }, sessionID } = props
    const assistant = await api.activate(id, sessionID)
    if (store.api() === api) store.apply({ type: "assistant.updated", properties: { assistant } })
  })
  return (
    <Show when={past()}>
      <div data-component="assistant-past-session-notice" class="shrink-0 border-b border-border-weak-base bg-surface-inset-base px-4 py-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <p role="status" class="flex-1 text-12-regular text-text-base">{t("assistant.pastSessionNotice")}</p>
          <Button size="small" variant="ghost" onClick={() => void action.run(() => open(props.assistant))}>{t("assistant.backToCurrentSession")}</Button>
          <Button size="small" variant="secondary" onClick={activate} disabled={action.state.busy || props.assistant.status !== "idle"}>
            {t("assistant.activateSession")}
          </Button>
        </div>
        <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
      </div>
    </Show>
  )
}

export function AssistantSessionPanels(props: { assistant: Assistant; api: Api; tab: string; setTab: (tab: string) => void; onOpen: () => void }) {
  const { t } = useLanguage()
  const work = useAssistantWork(props.assistant.id, props.api)
  const id = createUniqueId()
  const options = () => assistantPanels.map(({ value, label }) => ({ value, label: t(label) }))
  return (
    <section data-component="assistant-session-panels" class="flex h-full min-w-0 flex-col bg-background-base">
      <div class="shrink-0 border-b border-border-weak-base p-3">
        <SegmentedControl id={id} variant="tablist" fill current={props.tab} options={options()} onSelect={props.setTab} aria-label={t("assistant.title")} />
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${props.tab}`} tabIndex={0} class="min-h-0 flex-1 overflow-auto p-3 text-13-regular text-text-weak">
        {/* Keep the session action state alive while switching tabs. */}
        <div hidden={props.tab !== "sessions"}>
          <AssistantSessions assistant={props.assistant} api={props.api} onOpen={props.onOpen} />
        </div>
        <Switch>
          <Match when={props.tab === "work"}>
            <div class="flex flex-col gap-2">
              <Show when={work.state.error}><AssistantError error={work.state.error} retry={work.load} /></Show>
              <Show when={!work.state.items.length && !work.state.error}><p role="status">{t(work.state.loading ? "assistant.loadingWork" : "assistant.emptyWork")}</p></Show>
              <For each={work.state.items}>{(item) => <WorkCard item={item} api={props.api} />}</For>
            </div>
          </Match>
          <Match when={props.tab === "memory"}>
            <AssistantMemory id={props.assistant.id} api={props.api} />
          </Match>
          <Match when={props.tab === "details"}>
            <AssistantDetails assistant={props.assistant} api={props.api} />
          </Match>
        </Switch>
      </div>
    </section>
  )
}
