import { createResource, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Button } from "@opencode-ai/ui/button"
import { Popover } from "@opencode-ai/ui/popover"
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

export const assistantSessionHref = (target: { directory: string; sessionID: string }) =>
  `/${base64Encode(target.directory)}/session/${encodeURIComponent(target.sessionID)}`

export function AssistantSessionHeader(props: { assistant: Assistant; api: Api; sessionID: string }) {
  const { t, locale } = useLanguage()
  const store = useAssistants()
  const navigate = useNavigate()
  const action = useAction()
  const [local, setLocal] = createStore({ historyOpen: false })
  const [history, { refetch }] = createResource(
    () => local.historyOpen && { id: props.assistant.id, current: props.assistant.currentSessionID },
    async ({ id }) => {
      try {
        return { items: await props.api.sessions(id), error: undefined }
      } catch (error) {
        return { items: [], error }
      }
    },
  )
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
        <Popover
          open={local.historyOpen}
          onOpenChange={(value) => setLocal("historyOpen", value)}
          triggerAs={Button}
          triggerProps={{ size: "small", variant: "ghost" }}
          trigger={t("assistant.pastSessions")}
          title={t("assistant.pastSessions")}
          class="w-80 max-w-[calc(100vw-2rem)]"
        >
          <div class="max-h-80 overflow-y-auto px-1 pb-1 text-12-regular text-text-weak">
            <Show when={!history.loading} fallback={<p class="px-2 py-2" role="status">{t("assistant.loading")}</p>}>
              <Show when={history()?.error} fallback={
                <Show when={history()?.items.length} fallback={<p class="px-2 py-2">{t("assistant.emptySessionHistory")}</p>}>
                  <ul class="divide-y divide-border-weak-base">
                    <For each={history()?.items}>{(item) => (
                      <li>
                        <button
                          type="button"
                          aria-current={item.sessionID === props.sessionID ? "page" : undefined}
                          class="flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left hover:bg-surface-raised-base focus-visible:outline focus-visible:outline-border-focus"
                          onClick={() => { setLocal("historyOpen", false); open(item.sessionID) }}
                        >
                          <span class="flex w-full items-center justify-between gap-2">
                            <span class="text-12-medium text-text-strong">{t("assistant.sessionGeneration", { generation: item.generation })}</span>
                            <Show when={item.current}><span class="rounded bg-surface-inset-base px-1.5">{t("assistant.currentSession")}</span></Show>
                          </span>
                          <span class="w-full truncate" title={item.preview || item.title}>{item.preview || item.title}</span>
                          <time dateTime={new Date(item.timeStarted).toISOString()}>{new Date(item.timeStarted).toLocaleString(locale())}</time>
                        </button>
                      </li>
                    )}</For>
                  </ul>
                </Show>
              }>{(error) => <AssistantError error={error()} retry={() => void refetch()} />}</Show>
            </Show>
          </div>
        </Popover>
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

export function AssistantSessionPanels(props: { assistant: Assistant; api: Api }) {
  const { t } = useLanguage()
  const work = useAssistantWork(props.assistant.id, props.api)
  const [local, setLocal] = createStore({ tab: "work" })
  return (
    <section data-component="assistant-session-panels" aria-label={t("assistant.title")} class="h-full min-w-0 overflow-hidden bg-background-base">
      <Tabs value={local.tab} onChange={(tab) => setLocal("tab", tab)}>
        <Tabs.List aria-label={t("assistant.title")}>
          <Tabs.Trigger value="work">{t("assistant.workTab")}</Tabs.Trigger>
          <Tabs.Trigger value="memory">{t("assistant.memoryTab")}</Tabs.Trigger>
          <Tabs.Trigger value="details">{t("assistant.detailsTab")}</Tabs.Trigger>
        </Tabs.List>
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
