import { createSignal, Show } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant, Binding, createAssistantApi } from "@/context/assistant/api"
import { AdvisorAvailability, AssistantError, BindingOptions, BindingPicker, fieldClass, useAction, useAdvisorChoices } from "./controls"

export function CreateAssistantDialog(props: { primary: boolean; onOpen: (assistant: Assistant) => Promise<void> }) {
  const { t } = useLanguage()
  const dialog = useDialog()
  const store = useAssistants()
  const advisors = useAdvisorChoices()
  const action = useAction()
  const [created, setCreated] = createSignal<{ api: ReturnType<typeof createAssistantApi>; assistant: Assistant }>()
  const [draft, setDraft] = createStore<{ name: string; brain?: Binding; work: Binding | "same-as-brain" }>({ name: "", work: "same-as-brain" })
  const setBrain = (binding: Binding) => setDraft(produce((state) => { state.brain = binding }))
  const setWork = (binding: typeof draft.work) => setDraft(produce((state) => { state.work = binding }))
  const locked = () => action.state.busy || !!pendingOpen()
  const pendingOpen = () => {
    const result = created()
    return result && result.api === store.api() ? result.assistant : undefined
  }
  const options = () => advisors.state().value ?? []
  const inherited = () => store.state.list.find((assistant) => assistant.primary)?.brain?.advisor
  const enabled = (id: Binding["advisor"] | undefined) => options().some((choice) => choice.id === id)
  const ready = () => !!store.api() && !advisors.state().loading && !!draft.name.trim()
    && (props.primary ? enabled(draft.brain?.advisor) : !!inherited())
    && (draft.work === "same-as-brain" ? enabled(props.primary ? draft.brain?.advisor : inherited()) : enabled(draft.work.advisor))
  const create = () => {
    const api = store.api()
    let assistant = pendingOpen()
    if (!api || (!assistant && !ready())) return
    void action.run(async (isActive) => {
      if (!assistant) {
        assistant = await api.create({
          name: draft.name.trim(), primary: props.primary,
          brain: props.primary ? draft.brain : undefined,
          work: draft.work,
        })
        if (api !== store.api()) return
        store.apply({ type: "assistant.updated", properties: { assistant } })
        if (!isActive()) return
        // If opening fails, retry it without creating a second assistant.
        setCreated({ api, assistant })
      }
      await props.onOpen(assistant)
      if (isActive() && api === store.api()) dialog.close()
    })
  }
  return (
    <Dialog title={t(props.primary ? "assistant.setup" : "assistant.addWork")} description={t(props.primary ? "assistant.setupDescription" : "assistant.workDescription")}>
      <form class="flex flex-col gap-4 px-5 pb-5" onSubmit={(event) => { event.preventDefault(); create() }}>
        <label class="flex flex-col gap-1 text-12-medium text-text-base">
          {t("assistant.name")}
          <input data-autofocus required readOnly={!!pendingOpen()} maxLength={40} class={fieldClass} value={draft.name} onInput={(event) => setDraft("name", event.currentTarget.value)} />
        </label>
        <Show when={props.primary} fallback={<p class="text-12-regular text-text-weak">{t("assistant.inheritBrain")}</p>}>
          <BindingPicker label={t("assistant.brain")} choices={options()} current={draft.brain?.advisor} disabled={locked()} onSelect={(id) => { if (id !== "same-as-brain" && id !== draft.brain?.advisor) setBrain({ advisor: id }) }} />
          <BindingOptions binding={draft.brain} disabled={locked()} onChange={setBrain} />
        </Show>
        <BindingPicker label={t("assistant.workAdvisor")} choices={options()} current={draft.work === "same-as-brain" ? draft.work : draft.work.advisor} same disabled={locked()} onSelect={(id) => {
          if (id === "same-as-brain") setWork(id)
          else if (draft.work === "same-as-brain" || draft.work.advisor !== id) setWork({ advisor: id })
        }} />
        <BindingOptions binding={draft.work === "same-as-brain" ? undefined : draft.work} disabled={locked()} onChange={setWork} />
        <AdvisorAvailability loading={advisors.state().loading} error={advisors.state().error} empty={!options().length} retry={advisors.retry} />
        <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => dialog.close()} disabled={action.state.busy}>{t("assistant.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={action.state.busy || (!pendingOpen() && !ready())}>{t(action.state.busy ? "assistant.creating" : pendingOpen() ? "assistant.retry" : "assistant.create")}</Button>
        </div>
      </form>
    </Dialog>
  )
}
