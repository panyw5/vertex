import { createUniqueId, For, Match, Show, Switch } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { assistantSessionHref } from "./session-list"
import { Button } from "@opencode-ai/ui/button"
import { AssistantSessions } from "./sessions"
import { SegmentedControl } from "@opencode-ai/ui/segmented-control"
import { useLanguage } from "@/context/language"
import { useAssistantWork, useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { isPastAssistantSession } from "@/context/assistant/reducers"
import { AssistantError, useAction } from "./controls"
import { AssistantDetails } from "./details"
import { AssistantMemory } from "./memory"
import { AssistantAvatar } from "./sidebar"
import { WorkCard } from "./work-card"

type Api = ReturnType<typeof createAssistantApi>

export function AssistantSessionHeader(props: { assistant: Assistant; api: Api; sessionID: string }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const navigate = useNavigate()
  const action = useAction()
  const past = () => isPastAssistantSession(props.assistant, props.sessionID)
  const open = (sessionID: string) => navigate(assistantSessionHref({ directory: props.assistant.directory, sessionID }))
  const activate = () => void action.run(async () => {
    const assistant = await props.api.activate(props.assistant.id, props.sessionID)
    if (store.api() === props.api) store.apply({ type: "assistant.updated", properties: { assistant } })
  })
  return (
    <div data-component="assistant-session-header" class="shrink-0 border-b border-border-weak-base bg-background-base px-4 py-2">
      <div class="flex flex-wrap items-center gap-2">
        <AssistantAvatar assistant={props.assistant} />
        <div class="min-w-0 flex-1">
          <h1 class="truncate text-14-medium text-text-strong">{props.assistant.name}</h1>
          <p role="status" class="text-12-regular text-text-weak">{t(`assistant.status.${props.assistant.status}`)}</p>
        </div>
      </div>
      <Show when={past()}>
        <div class="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-surface-inset-base px-3 py-1.5">
          <p class="flex-1 text-12-regular text-text-base">{t("assistant.pastSessionNotice")}</p>
          <Button size="small" variant="ghost" onClick={() => {
            const current = props.assistant.currentSessionID
            if (current) open(current)
            else navigate(`/assistant/${encodeURIComponent(props.assistant.id)}`)
          }}>{t("assistant.backToCurrentSession")}</Button>
          <Button size="small" variant="secondary" onClick={activate} disabled={action.state.busy || props.assistant.status !== "idle"}>
            {t("assistant.activateSession")}
          </Button>
        </div>
      </Show>
      <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
    </div>
  )
}

export function AssistantSessionPanels(props: { assistant: Assistant; api: Api; tab: string; setTab: (tab: string) => void; onOpen: () => void }) {
  const { t } = useLanguage()
  const work = useAssistantWork(props.assistant.id, props.api)
  const id = createUniqueId()
  const options = () => [
    { value: "sessions", label: t("assistant.sessionsTab") },
    { value: "work", label: t("assistant.workTab") },
    { value: "memory", label: t("assistant.memoryTab") },
    { value: "details", label: t("assistant.detailsTab") },
  ]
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
              <For each={work.state.items}>{(item) => <WorkCard item={item} api={props.api} reload={work.load} />}</For>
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
