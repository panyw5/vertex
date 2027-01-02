import { createEffect, on, Show } from "solid-js"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import { AssistantError, useAction } from "./assistant/controls"
import { AssistantDetails } from "./assistant/details"
import { useOpenAssistant } from "./assistant/open"

// Compatibility for bookmarked assistant URLs. Normal navigation goes straight to the session.
export default function AssistantRoute() {
  const params = useParams()
  const store = useAssistants()
  const { t } = useLanguage()
  const open = useOpenAssistant()
  const selected = () => store.state.list.find((item) => item.id === params.id)
  return (
    <Show when={store.api()} keyed fallback={<p>{t("assistant.unavailable")}</p>}>
      {(api) => <Show when={selected()?.id} keyed fallback={
        <Show when={!store.state.loading} fallback={<p>{t("assistant.loading")}</p>}>
          <AssistantError error={store.state.error ?? t("assistant.unavailable")} retry={store.retryRoster} />
        </Show>
      }>{(id) => {
        const action = useAction()
        const go = () => action.run(() => open(selected()!, { replace: true }))
        createEffect(on(() => selected()?.id === id && !!selected()?.brain, (ready) => { if (ready) void go() }))
        return <Show when={selected()}>{(item) => <section class="mx-auto max-w-lg p-5">
          <Show when={item().brain} fallback={<AssistantDetails assistant={item()} api={api} />}>
            <Show when={action.state.error} fallback={<p>{t("assistant.loading")}</p>}>
              <AssistantError error={action.state.error} retry={go} />
            </Show>
          </Show>
        </section>}</Show>
      }}</Show>}
    </Show>
  )
}
