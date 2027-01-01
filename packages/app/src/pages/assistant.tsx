import { createMemo, For, Match, Show, Switch } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate, useParams } from "@solidjs/router"
import { Button } from "@opencode-ai/ui/button"
import { Tabs } from "@opencode-ai/ui/tabs"
import { useLanguage } from "@/context/language"
import { useAssistantPage, useAssistants } from "@/context/assistant/store"
import type { Assistant, createAssistantApi } from "@/context/assistant/api"
import { AssistantError, fieldClass, useAction } from "./assistant/controls"
import { AssistantDetails } from "./assistant/details"
import { AssistantMemory } from "./assistant/memory"
import { AssistantAvatar } from "./assistant/sidebar"
import { Timeline, WorkCard } from "./assistant/timeline"

type Api = ReturnType<typeof createAssistantApi>
export default function AssistantRoute() {
  const params = useParams()
  const store = useAssistants()
  const { t } = useLanguage()
  const scope = createMemo(() => {
    const api = store.api()
    const id = params.id
    if (api && id) return { api, id }
  })
  return <Show when={scope()} keyed fallback={<div class="p-5"><AssistantError error={store.state.error}>{t("assistant.unavailable")}</AssistantError></div>}>
    {({ api, id }) => <AssistantView api={api} id={id} />}
  </Show>
}

function AssistantView(props: { api: Api; id: string }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const navigate = useNavigate()
  const page = useAssistantPage(props.id, props.api)
  const state = page.state
  const [local, setLocal] = createStore({ tab: "work", draft: "" })
  const prompt = useAction()
  const control = useAction()
  const send = () => {
    const text = local.draft.trim()
    if (!text || !state.selected?.brain) return
    void prompt.run(async () => {
      const submitted = local.draft
      await props.api.prompt(props.id, [{ type: "text", text }])
      if (local.draft === submitted) setLocal("draft", "")
      void page.timeline()
    })
  }
  const stop = () => void control.run(async () => {
    await props.api.stop(props.id)
    await page.load()
  })
  const rotate = () => void control.run(async () => {
    const assistant = await props.api.rotate(props.id)
    if (store.api() === props.api) store.apply({ type: "assistant.updated", properties: { assistant } })
    await page.timeline()
  })
  const choices = (assistant: Assistant) => {
    const items = store.state.list.filter((item) => !item.settings.hidden || item.id === assistant.id)
    return items.some((item) => item.id === assistant.id) ? items : [...items, assistant]
  }
  return <Switch>
    <Match when={state.deleted}><p role="status" class="p-5 text-text-weak">{t("assistant.deleted")}</p></Match>
    <Match when={state.error && !state.selected}>
      <div class="p-5"><AssistantError error={state.error} retry={page.load}>{t("assistant.loadFailed")}</AssistantError></div>
    </Match>
    <Match when={state.loading && !state.selected}><p role="status" class="p-5 text-text-weak">{t("assistant.loading")}</p></Match>
    <Match when={state.selected}>
      {(assistant) => <div class="flex h-full min-h-0 min-w-0 flex-col bg-background-base" data-component="assistant-page">
        <header class="flex flex-wrap items-center gap-3 border-b border-border-weak-base px-5 py-3">
          <AssistantAvatar assistant={assistant()} large />
          <div class="min-w-0 flex-1">
            <h1 class="truncate text-18-medium text-text-strong">{assistant().name}</h1>
            <p class="text-12-regular text-text-weak" role="status">{t(`assistant.status.${assistant().status}`)}</p>
          </div>
          <select class={`${fieldClass} w-auto max-w-48`} aria-label={t("assistant.switch")} value={assistant().id} onChange={(event) => navigate(`/assistant/${encodeURIComponent(event.currentTarget.value)}`)}>
            <For each={choices(assistant())}>{(item) => <option value={item.id}>{item.name}</option>}</For>
          </select>
          <Button size="small" variant="ghost" onClick={rotate} disabled={control.state.busy || !assistant().brain || assistant().status === "replying" || assistant().status === "waiting"}>{t("assistant.rotate")}</Button>
        </header>
        <Show when={control.state.error}><AssistantError error={control.state.error} /></Show>
        <div class="grid min-h-0 flex-1 grid-rows-[minmax(12rem,1fr)_minmax(0,0.75fr)] overflow-auto lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-1">
          <div class="flex min-h-0 min-w-0 flex-col">
            <Timeline assistant={assistant()} page={page} api={props.api} />
            <form class="mx-auto flex w-full max-w-3xl flex-col gap-2 px-5 pb-4" onSubmit={(event) => { event.preventDefault(); send() }}>
              <Show when={prompt.state.error}><AssistantError error={prompt.state.error} /></Show>
              <textarea class={`${fieldClass} min-h-16 resize-none`} rows={2} aria-label={t("assistant.prompt")} placeholder={t("assistant.prompt")} value={local.draft} onInput={(event) => setLocal("draft", event.currentTarget.value)} disabled={!assistant().brain} />
              <div class="flex items-center justify-end gap-2">
                <Show when={assistant().status === "replying" || assistant().status === "waiting"}>
                  <Button type="button" variant="secondary" onClick={stop} disabled={control.state.busy}>{t("assistant.stop")}</Button>
                </Show>
                <Button type="submit" variant="primary" disabled={!assistant().brain || !local.draft.trim() || prompt.state.busy}>{t(prompt.state.busy ? "assistant.sending" : "assistant.send")}</Button>
              </div>
            </form>
          </div>
          <aside class="min-h-0 min-w-0 overflow-auto border-t border-border-weak-base lg:border-l lg:border-t-0">
            <Tabs value={local.tab} onChange={(tab) => setLocal("tab", tab)}>
              <Tabs.List aria-label={t("assistant.title")}>
                <Tabs.Trigger value="work">{t("assistant.workTab")}</Tabs.Trigger>
                <Tabs.Trigger value="memory">{t("assistant.memoryTab")}</Tabs.Trigger>
                <Tabs.Trigger value="details">{t("assistant.detailsTab")}</Tabs.Trigger>
              </Tabs.List>
              <Tabs.Content value="work" class="flex flex-col gap-3 p-3 text-12-regular text-text-weak">
                <Show when={state.workError}><AssistantError error={state.workError} retry={page.work} /></Show>
                <Show when={!state.work.length && !state.workError}><p role="status">{t(state.workLoading ? "assistant.loadingWork" : "assistant.emptyWork")}</p></Show>
                <For each={state.work}>{(item) => <WorkCard item={item} api={props.api} reload={page.work} />}</For>
              </Tabs.Content>
              <Tabs.Content value="memory" class="p-3 text-12-regular text-text-weak"><AssistantMemory id={props.id} api={props.api} /></Tabs.Content>
              <Tabs.Content value="details" class="p-3 text-12-regular text-text-base"><AssistantDetails assistant={assistant()} api={props.api} /></Tabs.Content>
            </Tabs>
          </aside>
        </div>
      </div>}
    </Match>
  </Switch>
}
