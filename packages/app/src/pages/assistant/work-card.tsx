import { Show } from "solid-js"
import { A } from "@solidjs/router"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { Button } from "@opencode-ai/ui/button"
import { Card, CardActions } from "@opencode-ai/ui/card"
import { Tag } from "@opencode-ai/ui/tag"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { AssistantWork, createAssistantApi } from "@/context/assistant/api"
import { AssistantError, useAction } from "./controls"

export function WorkCard(props: { item: AssistantWork; api: ReturnType<typeof createAssistantApi>; reload: () => Promise<void> }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const action = useAction()
  const update = (kind: "confirm" | "cancel") => void action.run(async () => {
    const work = await props.api[kind](props.item.assistantID, props.item.id)
    if (props.api === store.api()) store.apply({ type: "assistant.work.updated", properties: { work } })
    await props.reload()
  })
  return <Card role="article" class="gap-2 border! border-border-weak-base! bg-surface-base! p-3! before:hidden">
    <div class="flex flex-wrap items-center justify-between gap-1 text-12-medium text-text-weak">
      <span>{t("assistant.workSession")}</span>
      <Tag class="rounded-full!">{t(`assistant.workStatus.${props.item.status}`)}</Tag>
    </div>
    <p class="whitespace-pre-wrap break-words text-14-regular text-text-strong">{props.item.task}</p>
    <p class="truncate text-12-regular text-text-weak" title={props.item.directory}>{props.item.directory}</p>
    <Show when={props.item.error}><p class="break-words text-12-regular text-text-base">{props.item.error}</p></Show>
    <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
    <CardActions class="flex flex-wrap items-center gap-2 empty:hidden">
      <Show when={props.item.status === "waiting_confirm"}>
        <Button variant="primary" size="small" disabled={action.state.busy} onClick={() => update("confirm")}>{t("assistant.confirm")}</Button>
      </Show>
      <Show when={["waiting_confirm", "queued", "running"].includes(props.item.status)}>
        <Button variant="ghost" size="small" disabled={action.state.busy} onClick={() => update("cancel")}>{t("assistant.cancel")}</Button>
      </Show>
      <Show when={props.item.sessionID}>
        {(id) => <A class="rounded px-2 py-1 text-12-medium text-text-interactive-base hover:underline focus-visible:outline focus-visible:outline-border-focus" href={`/${base64Encode(props.item.directory)}/session/${encodeURIComponent(id())}`}>{t("assistant.viewSession")}</A>}
      </Show>
    </CardActions>
  </Card>
}
