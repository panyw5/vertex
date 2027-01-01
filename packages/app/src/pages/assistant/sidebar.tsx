import { createMemo, For, Show } from "solid-js"
import { A, useLocation } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Button } from "@opencode-ai/ui/button"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant } from "@/context/assistant/api"
import { AssistantError } from "./controls"
import { CreateAssistantDialog } from "./create-dialog"

export function AssistantAvatar(props: { assistant: Assistant; large?: boolean }) {
  const initials = () => Array.from(props.assistant.name.trim()).slice(0, 2).join("").toUpperCase()
  const avatar = () => {
    const value = props.assistant.avatar
    // The contract permits avatar JSON but does not define a schema.
    return typeof value === "string" && Array.from(value).length <= 4 ? value : initials()
  }
  return <span aria-hidden="true" class="grid shrink-0 place-items-center rounded-lg border border-border-interactive-selected bg-surface-interactive-weak text-text-strong" classList={{ "size-10 text-16-medium": props.large, "size-6 text-11-medium": !props.large }}>{avatar()}</span>
}

export function AssistantSidebar() {
  const { t } = useLanguage()
  const store = useAssistants()
  const dialog = useDialog()
  const location = useLocation()
  const primary = createMemo(() => store.state.list.some((assistant) => assistant.primary))
  const open = (isPrimary: boolean) => dialog.show(() => <CreateAssistantDialog primary={isPrimary} />)
  return (
    <section aria-label={t("assistant.title")} class="shrink-0 border-b border-border-weak-base px-3 py-2" data-component="assistant-sidebar">
      <div class="flex min-h-7 items-center justify-between gap-2 px-1">
        <h2 class="truncate text-12-medium text-text-weak">{t("assistant.title")}</h2>
        <Show when={primary() && !store.state.error}>
          <IconButton icon="plus" size="small" variant="ghost" aria-label={t("assistant.addWork")} title={t("assistant.addWork")} onClick={() => open(false)} />
        </Show>
      </div>
      <Show when={store.state.error}>
        <AssistantError error={store.state.error} retry={store.refresh}>{t("assistant.unavailable")}</AssistantError>
      </Show>
      <Show when={!store.state.error && !primary()}>
        <Show when={!store.state.loading} fallback={<p role="status" class="px-1 text-12-regular text-text-weak">{t("assistant.loading")}</p>}>
          <Button variant="ghost" size="small" class="max-w-full" onClick={() => open(true)}>{t("assistant.setup")}</Button>
        </Show>
      </Show>
      <ul class="max-h-44 overflow-auto">
        <For each={store.state.list.filter((assistant) => !assistant.settings.hidden || location.pathname === `/assistant/${assistant.id}`)}>{(assistant) => (
          <li>
            <A href={`/assistant/${encodeURIComponent(assistant.id)}`} end activeClass="bg-surface-interactive-weak" class="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 hover:bg-surface-base-hover focus-visible:outline focus-visible:outline-border-focus">
              <AssistantAvatar assistant={assistant} />
              <span class="min-w-0 flex-1 truncate text-13-medium text-text-strong">{assistant.name}</span>
              <Show when={assistant.primary}><span class="shrink-0 text-11-regular text-text-weak">{t("assistant.primary")}</span></Show>
            </A>
          </li>
        )}</For>
      </ul>
    </section>
  )
}
