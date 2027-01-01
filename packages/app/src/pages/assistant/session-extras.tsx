import { For, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { assistantSessionHref } from "./session-list"
import { Button } from "@opencode-ai/ui/button"
import { AssistantSessions } from "./sessions"
import { Tabs } from "@opencode-ai/ui/tabs"
import { useLanguage } from "@/context/language"
import { useAssistantWork, useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { isPastAssistantSession } from "@/context/assistant/reducers"
import { AssistantError, fieldClass, useAction } from "./controls"
import { AssistantDetails } from "./details"
import { AssistantMemory } from "./memory"
import { AssistantAvatar } from "./sidebar"
import { WorkCard } from "./work-card"

type Api = ReturnType<typeof createAssistantApi>

export function AssistantSessionHeader(props: { assistant: Assistant; api: Api; sessionID: string; showSessions: () => void }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const navigate = useNavigate()
  const action = useAction()
  const past = () => isPastAssistantSession(props.assistant, props.sessionID)
  const open = (sessionID: string) => navigate(assistantSessionHref({ directory: props.assistant.directory, sessionID }))
  const rotate = () => void action.run(async () => {
    const viewed = props.sessionID
    const assistant = await props.api.rotate(props.assistant.id)
    if (store.api() !== props.api) return
    store.apply({ type: "assistant.updated", properties: { assistant } })
    if (props.sessionID === viewed && assistant.currentSessionID) open(assistant.currentSessionID)
  })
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
        <select class={`${fieldClass} w-auto max-w-40`} aria-label={t("assistant.switch")} value={props.assistant.id} onChange={(event) => navigate(`/assistant/${encodeURIComponent(event.currentTarget.value)}`)}>
          <For each={store.state.list.filter((item) => !item.settings.hidden || item.id === props.assistant.id)}>
            {(item) => <option value={item.id}>{item.name}</option>}
          </For>
        </select>
        <Button size="small" variant="ghost" onClick={props.showSessions}>{t("assistant.pastSessions")}</Button>
        <Button size="small" variant="ghost" onClick={rotate} disabled={past() || action.state.busy || props.assistant.status !== "idle"}>
          {t("assistant.rotate")}
        </Button>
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
  return (
    <section data-component="assistant-session-panels" aria-label={t("assistant.title")} class="h-full min-w-0 overflow-hidden bg-background-base">
      <Tabs value={props.tab} onChange={props.setTab}>
        <Tabs.List aria-label={t("assistant.title")}>
          <Tabs.Trigger value="sessions">{t("assistant.sessionsTab")}</Tabs.Trigger>
          <Tabs.Trigger value="work">{t("assistant.workTab")}</Tabs.Trigger>
          <Tabs.Trigger value="memory">{t("assistant.memoryTab")}</Tabs.Trigger>
          <Tabs.Trigger value="details">{t("assistant.detailsTab")}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="sessions" class="overflow-auto px-2 py-1 text-12-regular text-text-weak">
          <AssistantSessions assistant={props.assistant} api={props.api} onOpen={props.onOpen} />
        </Tabs.Content>
        <Tabs.Content value="work" class="flex flex-col gap-3 overflow-auto p-3 text-12-regular text-text-weak">
          <Show when={work.state.error}><AssistantError error={work.state.error} retry={work.load} /></Show>
          <Show when={!work.state.items.length && !work.state.error}><p role="status">{t(work.state.loading ? "assistant.loadingWork" : "assistant.emptyWork")}</p></Show>
          <For each={work.state.items}>{(item) => <WorkCard item={item} api={props.api} reload={work.load} />}</For>
        </Tabs.Content>
        <Tabs.Content value="memory" class="overflow-auto p-3 text-12-regular text-text-weak"><AssistantMemory id={props.assistant.id} api={props.api} /></Tabs.Content>
        <Tabs.Content value="details" class="overflow-auto p-3 text-12-regular text-text-base"><AssistantDetails assistant={props.assistant} api={props.api} /></Tabs.Content>
      </Tabs>
    </section>
  )
}
