import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Card } from "@opencode-ai/ui/card"
import { Switch } from "@opencode-ai/ui/switch"
import { TextField } from "@opencode-ai/ui/text-field"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant, AssistantPatch, AssistantSettings, Binding, createAssistantApi } from "@/context/assistant/api"
import { AdvisorAvailability, AssistantError, BindingOptions, BindingPicker, useAction, useAdvisorChoices } from "./controls"

const switches = ["confirmDispatch", "notify", "mute", "hidden"] as const
const numbers = ["handoffBudget", "maxConcurrent"] as const
const sectionClass = "min-w-0 gap-3 border! border-border-weak-base! bg-surface-base! p-3! before:hidden"
type Api = ReturnType<typeof createAssistantApi>

export function AssistantDetails(props: { assistant: Assistant; api: Api }) {
  const scope = createMemo(() => ({ id: props.assistant.id, api: props.api }))
  return <Show when={scope()} keyed>{({ api }) => <DetailsForm assistant={props.assistant} api={api} />}</Show>
}

function DetailsForm(props: { assistant: Assistant; api: Api }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const action = useAction()
  const [confirmDelete, setConfirmDelete] = createSignal(false)
  const remove = () => void action.run(async () => {
    const { assistant: { id }, api } = props
    await api.delete(id)
    if (store.api() === api) store.apply({ type: "assistant.deleted", properties: { id } })
  })
  const advisors = useAdvisorChoices()
  const [draft, setDraft] = createStore<{
    name?: string; brain?: Binding; work?: Binding; standingInstructions?: string;
    flags: Partial<AssistantSettings>; numbers: Partial<Record<(typeof numbers)[number], string>>
  }>({ flags: {}, numbers: {} })
  const choices = () => advisors.state().value ?? []
  const setBinding = (kind: "brain" | "work", binding: Binding | undefined) =>
    setDraft(produce((state) => { state[kind] = binding }))
  const valid = () => numbers.every((key) => {
    const value = draft.numbers[key]
    if (value === undefined) return true
    const number = Number(value)
    return Number.isSafeInteger(number) && number > 0 && (key !== "handoffBudget" || number <= 512_000)
  })
  const dirty = () => draft.name !== undefined || draft.brain || draft.work || draft.standingInstructions !== undefined
    || Object.keys(draft.flags).length || Object.keys(draft.numbers).length
  createEffect(on(dirty, (changed) => { if (changed) action.clearSaved() }))
  const save = () => void action.run(async (isActive) => {
    const { assistant: { id }, api } = props
    const settings: Partial<AssistantSettings> = { ...draft.flags }
    for (const key of numbers) if (draft.numbers[key] !== undefined) settings[key] = Number(draft.numbers[key])
    const patch: AssistantPatch = {
      name: draft.name?.trim(), brain: draft.brain, work: draft.work, standingInstructions: draft.standingInstructions,
      settings: Object.keys(settings).length ? settings : undefined,
    }
    const assistant = await api.patch(id, patch)
    if (store.api() !== api) return
    store.apply({ type: "assistant.updated", properties: { assistant } })
    if (isActive()) setDraft({ name: undefined, brain: undefined, work: undefined, standingInstructions: undefined, flags: {}, numbers: {} })
  })
  return <form class="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (valid() && dirty()) save() }}>
    <fieldset disabled={action.state.busy} class="flex min-w-0 flex-col gap-3">
      <Card class={sectionClass}>
        <h2 class="text-13-medium text-text-strong">{t("assistant.profile")}</h2>
        <TextField label={t("assistant.name")} maxLength={40} required value={draft.name ?? props.assistant.name} onChange={(value) => setDraft("name", value)} />
        <TextField multiline label={t("assistant.instructions")} class="max-h-48 min-h-20" maxLength={20000} value={draft.standingInstructions ?? props.assistant.standingInstructions ?? ""} onChange={(value) => setDraft("standingInstructions", value)} />
      </Card>
      <Card class={sectionClass}>
        <h2 class="text-13-medium text-text-strong">{t("assistant.advisors")}</h2>
        <BindingPicker label={t("assistant.brain")} choices={choices()} disabled={action.state.busy} current={(draft.brain ?? props.assistant.brain)?.advisor} onSelect={(id) => {
          if (id !== "same-as-brain" && id !== (draft.brain ?? props.assistant.brain)?.advisor) setBinding("brain", id === props.assistant.brain?.advisor ? undefined : { advisor: id })
        }} />
        <BindingOptions binding={draft.brain ?? props.assistant.brain} disabled={action.state.busy} onChange={(value) => setBinding("brain", value)} />
        <BindingPicker label={t("assistant.workAdvisor")} choices={choices()} disabled={action.state.busy} current={(draft.work ?? props.assistant.work)?.advisor} onSelect={(id) => {
          if (id !== "same-as-brain" && id !== (draft.work ?? props.assistant.work)?.advisor) setBinding("work", id === props.assistant.work?.advisor ? undefined : { advisor: id })
        }} />
        <BindingOptions binding={draft.work ?? props.assistant.work} disabled={action.state.busy} onChange={(value) => setBinding("work", value)} />
        <AdvisorAvailability loading={advisors.state().loading} error={advisors.state().error} empty={!choices().length} retry={advisors.retry} />
      </Card>
      <Card class={sectionClass}>
        <h2 class="text-13-medium text-text-strong">{t("assistant.settings")}</h2>
        <For each={numbers}>{(key) => (
          <TextField label={t(`assistant.settings.${key}`)} type="number" min={1} max={key === "handoffBudget" ? 512_000 : undefined} step={1} value={String(draft.numbers[key] ?? props.assistant.settings[key])} onChange={(value) => setDraft("numbers", key, value)} />
        )}</For>
        <div class="flex flex-col gap-2 border-t border-border-weak-base pt-3">
          <For each={switches}>{(key) => (
            <Switch class="w-full justify-between" disabled={action.state.busy} checked={draft.flags[key] ?? props.assistant.settings[key]} onChange={(checked) => setDraft("flags", key, checked)}>
              {t(`assistant.settings.${key}`)}
            </Switch>
          )}</For>
        </div>
      </Card>
    </fieldset>
    <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
    <div class="flex items-center gap-2">
      <Button type="submit" variant="primary" disabled={action.state.busy || !valid() || !dirty() || !(draft.name ?? props.assistant.name).trim()}>{t("assistant.save")}</Button>
      <Show when={action.state.saved && !dirty()}><span role="status">{t("assistant.saved")}</span></Show>
    </div>
    <Show when={confirmDelete()} fallback={
      <Button type="button" variant="secondary" disabled={action.state.busy} onClick={() => setConfirmDelete(true)}>{t("assistant.delete")}</Button>
    }>
      <p role="status">{t("assistant.deleteConfirm")}</p>
      <div class="flex gap-2">
        <Button type="button" variant="secondary" disabled={action.state.busy} onClick={remove}>{t("assistant.delete")}</Button>
        <Button type="button" variant="ghost" disabled={action.state.busy} onClick={() => setConfirmDelete(false)}>{t("assistant.cancel")}</Button>
      </div>
    </Show>
  </form>
}
