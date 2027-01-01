import { createEffect, createMemo, createResource, For, Match, onCleanup, Show, Switch } from "solid-js"
import { A } from "@solidjs/router"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { DataProvider } from "@opencode-ai/ui/context"
import { Message, MessageDivider } from "@opencode-ai/ui/message-part"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { mainDomain } from "@/context/server/routing"
import { useAssistants, type useAssistantPage } from "@/context/assistant/store"
import type { Assistant, AssistantEvent, AssistantWork, createAssistantApi } from "@/context/assistant/api"
import { AssistantError, useAction } from "./controls"

const sessionHref = (directory: string, id: string) => `/${base64Encode(directory)}/session/${encodeURIComponent(id)}`
type Page = ReturnType<typeof useAssistantPage>
type Api = ReturnType<typeof createAssistantApi>

function TimelineMessage(props: { directory: string; sessionID: string; messageID: string }) {
  const { t } = useLanguage()
  const assistants = useAssistants()
  const sdk = useGlobalSDK()
  const [message, { refetch }] = createResource(async () => {
    try {
      const response = await assistants.sessionClient(props.directory).session.message(
        { sessionID: props.sessionID, messageID: props.messageID }, { throwOnError: true },
      )
      return { data: response.data }
    } catch (error) {
      return { error }
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(sdk.listenAll(({ domain, details }) => {
    if (domain !== mainDomain) return
    const id = details.type === "message.updated" ? details.properties.info.id
      : details.type === "message.part.updated" ? details.properties.part.messageID
      : details.type === "message.part.delta" ? details.properties.messageID : undefined
    if (id !== props.messageID || timer) return
    timer = setTimeout(() => { timer = undefined; void refetch() }, 250)
  }))
  onCleanup(() => clearTimeout(timer))
  return <Show when={message()?.data} fallback={
    <Show when={message()?.error} fallback={<p role="status" class="text-12-regular text-text-weak">{t("assistant.loadingMessage")}</p>}>
      <AssistantError error={message()?.error} retry={() => { void refetch() }}>{t("assistant.messageFailed")}</AssistantError>
    </Show>
  }>
    {(entry) => <DataProvider
      directory={props.directory}
      onSessionHref={(id) => sessionHref(props.directory, id)}
      data={{ session: [], session_status: {}, session_diff: {}, message: { [props.sessionID]: [entry().info] }, part: { [props.messageID]: entry().parts } }}
    >
      <Message message={entry().info} parts={entry().parts} />
    </DataProvider>}
  </Show>
}

export function WorkCard(props: { item: AssistantWork; api: Api; reload: () => Promise<void> }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const action = useAction()
  const update = (kind: "confirm" | "cancel") => void action.run(async () => {
    const work = await props.api[kind](props.item.assistantID, props.item.id)
    if (props.api === store.api()) {
      store.apply({ type: "assistant.work.updated", properties: { work } })
    }
    await props.reload()
  })
  return <article class="flex flex-col gap-2 rounded-lg border border-border-weak-base bg-surface-inset-base p-3">
    <div class="flex flex-wrap items-center justify-between gap-1 text-12-medium text-text-weak">
      <span>{t("assistant.workSession")}</span>
      <span>{t(`assistant.workStatus.${props.item.status}`)}</span>
    </div>
    <p class="whitespace-pre-wrap break-words text-14-regular text-text-strong">{props.item.task}</p>
    <p class="truncate text-12-regular text-text-weak" title={props.item.directory}>{props.item.directory}</p>
    <Show when={props.item.error}><p class="break-words text-12-regular text-text-base">{props.item.error}</p></Show>
    <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
    <div class="flex flex-wrap items-center gap-2">
      <Show when={props.item.status === "waiting_confirm"}>
        <Button variant="primary" size="small" disabled={action.state.busy} onClick={() => update("confirm")}>{t("assistant.confirm")}</Button>
      </Show>
      <Show when={["waiting_confirm", "queued", "running"].includes(props.item.status)}>
        <Button variant="ghost" size="small" disabled={action.state.busy} onClick={() => update("cancel")}>{t("assistant.cancel")}</Button>
      </Show>
      <Show when={props.item.sessionID}>
        {(id) => <A class="rounded px-2 py-1 text-12-medium text-text-interactive-base hover:underline focus-visible:outline focus-visible:outline-border-focus" href={sessionHref(props.item.directory, id())}>{t("assistant.viewSession")}</A>}
      </Show>
    </div>
  </article>
}

function workID(event: AssistantEvent) {
  const data = event.data
  if (data && typeof data === "object" && "workID" in data && typeof data.workID === "string") return data.workID
}

export function Timeline(props: { assistant: Assistant; page: Page; api: Api }) {
  const { t } = useLanguage()
  const state = props.page.state
  // Work updates change the existing card rather than inserting a copy for each transition.
  const events = createMemo(() => {
    const seen = new Set<string>()
    return state.events.filter((event) => {
      const id = event.kind === "work" ? workID(event) : undefined
      if (!id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
  })
  let scroll: HTMLDivElement | undefined
  let pinned = true
  createEffect(() => {
    if (state.events.at(-1)?.seq === undefined || !pinned || !scroll) return
    scroll.scrollTop = scroll.scrollHeight
  })
  const loadOlder = async () => {
    const el = scroll
    const height = el?.scrollHeight ?? 0
    await props.page.timeline(true)
    if (el?.isConnected) el.scrollTop += el.scrollHeight - height
  }
  return <div ref={scroll} class="min-h-0 flex-1 overflow-auto [overflow-anchor:none]" onScroll={(event) => {
    const el = event.currentTarget
    pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }}>
    <div class="mx-auto flex w-full max-w-3xl flex-col gap-5 px-5 py-5">
      <Show when={state.timelineError}>
        <AssistantError error={state.timelineError} retry={() => { void props.page.timeline() }} />
      </Show>
      <Show when={state.more}>
        <Button size="small" variant="ghost" class="self-center" disabled={state.timelineLoading} onClick={() => { void loadOlder() }}>{t("assistant.loadOlder")}</Button>
      </Show>
      <Show when={!state.events.length && !state.timelineError}>
        <p role="status" class="py-8 text-center text-14-regular text-text-weak">{t(state.timelineLoading ? "assistant.loadingTimeline" : "assistant.emptyTimeline")}</p>
      </Show>
      <For each={events()}>{(event) => (
        <Switch>
          <Match when={event.kind === "session_boundary"}>
            <MessageDivider label={t("assistant.sessionBoundary")} />
          </Match>
          <Match when={event.kind === "message"}>
            <Show when={event.sessionID && event.messageID} fallback={<p class="text-12-regular text-text-weak">{t("assistant.messageFailed")}</p>}>
              <TimelineMessage directory={props.assistant.directory} sessionID={event.sessionID!} messageID={event.messageID!} />
            </Show>
          </Match>
          <Match when={event.kind === "work"}>
            <Show when={state.work.find((item) => item.id === workID(event))} fallback={<MessageDivider label={t("assistant.workSession")} />}>
              {(item) => <WorkCard item={item()} api={props.api} reload={props.page.work} />}
            </Show>
          </Match>
          <Match when={event.kind === "memory"}><MessageDivider label={t("assistant.memoryUpdated")} /></Match>
          <Match when={event.kind === "notice"}><MessageDivider label={t("assistant.notice")} /></Match>
        </Switch>
      )}</For>
    </div>
  </div>
}
