import { createMemo, createResource, ErrorBoundary, Show, Suspense } from "solid-js"
import { Navigate, useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { createAssistantApi } from "@/context/assistant/api"
import { AssistantError } from "./assistant/controls"
import { AssistantDetails } from "./assistant/details"
import { assistantSessionHref } from "./assistant/session-extras"

export default function AssistantRoute() {
  const params = useParams()
  const store = useAssistants()
  const { t } = useLanguage()
  const scope = createMemo(() => {
    const api = store.api()
    if (api && params.id) return { api, id: params.id }
  })
  return (
    <Show when={scope()} keyed fallback={<p class="p-5 text-text-weak">{t("assistant.unavailable")}</p>}>
      {({ api, id }) => (
        <ErrorBoundary fallback={(error, reset) => <div class="p-5"><AssistantError error={error} retry={reset}>{t("assistant.loadFailed")}</AssistantError></div>}>
          <Suspense fallback={<p role="status" class="p-5 text-text-weak">{t("assistant.loading")}</p>}>
            <OpenAssistant id={id} api={api} />
          </Suspense>
        </ErrorBoundary>
      )}
    </Show>
  )
}

function OpenAssistant(props: { id: string; api: ReturnType<typeof createAssistantApi> }) {
  const store = useAssistants()
  const [assistant] = createResource(async () => {
    const result = await props.api.get(props.id)
    if (store.api() === props.api) store.apply({ type: "assistant.updated", properties: { assistant: result } })
    return result
  })
  const selected = () => store.state.list.find((item) => item.id === props.id) ?? assistant()
  const [target] = createResource(() => selected()?.brain ? props.id : undefined, (id) => props.api.session(id))
  return (
    <Show when={assistant()}>
      <Show when={selected()?.brain} fallback={
        <Show when={selected()}>{(item) => <section class="mx-auto max-w-lg p-5"><h1 class="mb-3 text-18-medium">{item().name}</h1><AssistantDetails assistant={item()} api={props.api} /></section>}</Show>
      }>
        <Show when={target()}>{(session) => <Navigate href={assistantSessionHref(session())} />}</Show>
      </Show>
    </Show>
  )
}
