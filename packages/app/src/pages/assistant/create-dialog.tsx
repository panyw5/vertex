import { Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Dialog } from "@opencode-ai/ui/dialog"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { Binding } from "@/context/assistant/api"
import { AdvisorAvailability, AssistantError, BindingPicker, fieldClass, useAction, useAdvisorChoices } from "./controls"

export function CreateAssistantDialog(props: { primary: boolean }) {
  const { t } = useLanguage()
  const dialog = useDialog()
  const navigate = useNavigate()
  const store = useAssistants()
  const [advisors, { refetch }] = useAdvisorChoices()
  const action = useAction()
  const [draft, setDraft] = createStore({ name: "", brain: undefined as Binding["advisor"] | undefined, work: "same-as-brain" as Binding["advisor"] | "same-as-brain" })
  const options = () => advisors()?.choices ?? []
  const inherited = () => store.state.list.find((assistant) => assistant.primary)?.brain?.advisor
  const enabled = (id: Binding["advisor"] | undefined) => options().some((choice) => choice.id === id)
  const ready = () => !!store.api() && !advisors.loading && !!draft.name.trim()
    && (props.primary ? enabled(draft.brain) : !!inherited())
    && (draft.work === "same-as-brain" ? enabled(props.primary ? draft.brain : inherited()) : enabled(draft.work))
  const create = () => {
    const api = store.api()
    if (!api || !ready()) return
    void action.run(async () => {
      const assistant = await api.create({
        name: draft.name.trim(), primary: props.primary,
        brain: props.primary && draft.brain ? { advisor: draft.brain } : undefined,
        work: draft.work === "same-as-brain" ? "same-as-brain" : { advisor: draft.work },
      })
      if (api !== store.api()) return
      store.apply({ type: "assistant.updated", properties: { assistant } })
      dialog.close()
      navigate(`/assistant/${encodeURIComponent(assistant.id)}`)
    })
  }
  return (
    <Dialog title={t(props.primary ? "assistant.setup" : "assistant.addWork")} description={t(props.primary ? "assistant.setupDescription" : "assistant.workDescription")}>
      <form class="flex flex-col gap-4 px-5 pb-5" onSubmit={(event) => { event.preventDefault(); create() }}>
        <label class="flex flex-col gap-1 text-12-medium text-text-base">
          {t("assistant.name")}
          <input data-autofocus required maxLength={40} class={fieldClass} value={draft.name} onInput={(event) => setDraft("name", event.currentTarget.value)} />
        </label>
        <Show when={props.primary} fallback={<p class="text-12-regular text-text-weak">{t("assistant.inheritBrain")}</p>}>
          <BindingPicker label={t("assistant.brain")} choices={options()} current={draft.brain} disabled={action.state.busy} onSelect={(id) => { if (id !== "same-as-brain") setDraft("brain", id) }} />
        </Show>
        <BindingPicker label={t("assistant.workAdvisor")} choices={options()} current={draft.work} same disabled={action.state.busy} onSelect={(id) => setDraft("work", id)} />
        <AdvisorAvailability loading={advisors.loading} error={advisors()?.error} empty={!options().length} retry={() => { void refetch() }} />
        <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => dialog.close()} disabled={action.state.busy}>{t("assistant.cancel")}</Button>
          <Button type="submit" variant="primary" disabled={!ready() || action.state.busy}>{t(action.state.busy ? "assistant.creating" : "assistant.create")}</Button>
        </div>
      </form>
    </Dialog>
  )
}
