import { For, Show, createEffect, createSignal, on } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { useLanguage } from "@/context/language"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant, AssistantPatch, AssistantSettings, Binding, createAssistantApi } from "@/context/assistant/api"
import { AdvisorAvailability, AssistantError, BindingPicker, fieldClass, useAction, useAdvisorChoices } from "./controls"

const switches = ["confirmDispatch", "notify", "mute", "hidden"] as const
const numbers = ["handoffBudget", "maxConcurrent"] as const
type Api = ReturnType<typeof createAssistantApi>

export function AssistantDetails(props: { assistant: Assistant; api: Api }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const action = useAction()
  const [confirmDelete, setConfirmDelete] = createSignal(false)
  const remove = () => void action.run(async () => {
    const id = props.assistant.id
    await props.api.delete(id)
    if (store.api() === props.api) store.apply({ type: "assistant.deleted", properties: { id } })
  })
  const [advisors, { refetch }] = useAdvisorChoices()
  const [draft, setDraft] = createStore<{
    name?: string; brain?: Binding; work?: Binding; standingInstructions?: string;
    flags: Partial<AssistantSettings>; numbers: Partial<Record<(typeof numbers)[number], string>>
  }>({ flags: {}, numbers: {} })
  const choices = () => advisors()?.choices ?? []
  const valid = () => numbers.every((key) => {
    const value = draft.numbers[key]
    if (value === undefined) return true
    const number = Number(value)
    return Number.isSafeInteger(number) && number > 0 && (key !== "handoffBudget" || number <= 512_000)
  })
  const dirty = () => draft.name !== undefined || draft.brain || draft.work || draft.standingInstructions !== undefined
    || Object.keys(draft.flags).length || Object.keys(draft.numbers).length
  createEffect(on(dirty, (changed) => { if (changed) action.clearSaved() }))
  const save = () => void action.run(async () => {
    const settings: Partial<AssistantSettings> = { ...draft.flags }
    for (const key of numbers) if (draft.numbers[key] !== undefined) settings[key] = Number(draft.numbers[key])
    const patch: AssistantPatch = {
      name: draft.name?.trim(), brain: draft.brain, work: draft.work, standingInstructions: draft.standingInstructions,
      settings: Object.keys(settings).length ? settings : undefined,
    }
    const assistant = await props.api.patch(props.assistant.id, patch)
    if (store.api() === props.api) store.apply({ type: "assistant.updated", properties: { assistant } })
    setDraft({ name: undefined, brain: undefined, work: undefined, standingInstructions: undefined, flags: {}, numbers: {} })
  })
  return <form class="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); if (valid() && dirty()) save() }}>
    <fieldset disabled={action.state.busy} class="flex min-w-0 flex-col gap-3">
      <label class="flex flex-col gap-1">{t("assistant.name")}
        <input class={fieldClass} maxLength={40} required value={draft.name ?? props.assistant.name} onInput={(event) => setDraft("name", event.currentTarget.value)} />
      </label>
      <BindingPicker label={t("assistant.brain")} choices={choices()} current={(draft.brain ?? props.assistant.brain)?.advisor} onSelect={(id) => {
        if (id !== "same-as-brain") setDraft("brain", id === props.assistant.brain?.advisor ? undefined : { advisor: id })
      }} />
      <BindingPicker label={t("assistant.workAdvisor")} choices={choices()} current={(draft.work ?? props.assistant.work)?.advisor} onSelect={(id) => {
        if (id !== "same-as-brain") setDraft("work", id === props.assistant.work?.advisor ? undefined : { advisor: id })
      }} />
      <AdvisorAvailability loading={advisors.loading} error={advisors()?.error} empty={!choices().length} retry={() => { void refetch() }} />
      <label class="flex flex-col gap-1">{t("assistant.instructions")}
        <textarea class={`${fieldClass} min-h-24 resize-y`} maxLength={20000} value={draft.standingInstructions ?? props.assistant.standingInstructions} onInput={(event) => setDraft("standingInstructions", event.currentTarget.value)} />
      </label>
      <fieldset class="flex min-w-0 flex-col gap-2 border-t border-border-weak-base pt-2">
        <legend class="pr-2 text-12-medium text-text-strong">{t("assistant.settings")}</legend>
        <For each={numbers}>{(key) => <label class="flex items-center justify-between gap-2">
          {t(`assistant.settings.${key}`)}
          <input type="number" min="1" max={key === "handoffBudget" ? 512_000 : undefined} step="1" class={`${fieldClass} max-w-28`} value={draft.numbers[key] ?? props.assistant.settings[key]} onInput={(event) => setDraft("numbers", key, event.currentTarget.value)} />
        </label>}</For>
        <For each={switches}>{(key) => <label class="flex items-center gap-2">
          <input type="checkbox" checked={draft.flags[key] ?? props.assistant.settings[key]} onChange={(event) => setDraft("flags", key, event.currentTarget.checked)} />
          {t(`assistant.settings.${key}`)}
        </label>}</For>
      </fieldset>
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
