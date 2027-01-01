import { createResource, Show, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { Select } from "@opencode-ai/ui/select"
import { Button } from "@opencode-ai/ui/button"
import { AgentBrandChip } from "@/components/agent-brand-chip"
import { CHANNEL_LABELS, loadLocalAgentToggles, readyChannels } from "@/components/session-channel-picker"
import { useAssistants } from "@/context/assistant/store"
import type { Binding } from "@/context/assistant/api"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"

export const fieldClass = "w-full rounded-md border border-border-weak-base bg-background-base px-3 py-2 text-14-regular text-text-strong focus-visible:outline focus-visible:outline-border-focus"

export function AssistantError(props: ParentProps<{ error: unknown; retry?: () => void }>) {
  const { t } = useLanguage()
  return (
    <div role="alert" class="rounded-md border border-border-weak-base bg-surface-inset-base p-2 text-12-regular text-text-base">
      <p>{props.children ?? t("assistant.requestFailed")}</p>
      <Show when={props.error instanceof Error && props.error.message}>
        {(message) => <p class="break-words text-text-weak">{message()}</p>}
      </Show>
      <Show when={props.retry}>
        <Button size="small" variant="ghost" onClick={() => props.retry?.()}>{t("assistant.retry")}</Button>
      </Show>
    </div>
  )
}

export function useAction() {
  const [state, set] = createStore({ busy: false, error: undefined as unknown, saved: false })
  const run = async (action: () => Promise<void>) => {
    if (state.busy) return
    set({ busy: true, error: undefined, saved: false })
    try {
      await action()
      set("saved", true)
    } catch (error) {
      set("error", error)
    } finally {
      set("busy", false)
    }
  }
  return { state, run, clearSaved: () => set("saved", false) }
}

export function useAdvisorChoices() {
  const store = useAssistants()
  const platform = usePlatform()
  return createResource(store.api, async () => {
    try {
      const [config, toggles] = await Promise.all([
        store.sessionClient().global.config.get({ throwOnError: true }),
        loadLocalAgentToggles(platform.cliAgents),
      ])
      return { choices: readyChannels(config.data, toggles), error: undefined }
    } catch (error) {
      return { choices: [], error }
    }
  })
}

type Choice = { id: Binding["advisor"] | "same-as-brain"; label: string }
export function BindingPicker(props: {
  label: string
  choices: Choice[]
  current?: Choice["id"]
  same?: boolean
  disabled?: boolean
  onSelect: (id: Choice["id"]) => void
}) {
  const { t } = useLanguage()
  const options = () => props.same ? [{ id: "same-as-brain", label: t("assistant.sameBrain") } as Choice, ...props.choices] : props.choices
  const current = () => options().find((choice) => choice.id === props.current)
  const render = (choice: Choice) => choice.id === "same-as-brain" ? choice.label : <AgentBrandChip name={choice.id} label={choice.label} />
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <span class="text-12-medium text-text-base">{props.label}</span>
      <Select
        aria-label={props.label}
        triggerProps={{ "aria-label": props.label }}
        triggerVariant="field"
        options={options()}
        current={current()}
        disabled={props.disabled || options().length === 0}
        placeholder={props.current ? CHANNEL_LABELS[props.current] ?? props.current : t("assistant.chooseAdvisor")}
        label={(choice) => choice.label}
        value={(choice) => choice.id}
        renderValue={render}
        onSelect={(choice) => { if (choice) props.onSelect(choice.id) }}
      >
        {(choice) => choice && render(choice)}
      </Select>
    </div>
  )
}

export function AdvisorAvailability(props: { loading: boolean; error: unknown; empty: boolean; retry: () => void }) {
  const { t } = useLanguage()
  return <>
    <Show when={props.loading}><p role="status" class="text-text-weak text-12-regular">{t("assistant.loadingAdvisors")}</p></Show>
    <Show when={!props.loading && props.error}>
      <AssistantError error={props.error} retry={props.retry}>{t("assistant.advisorsFailed")}</AssistantError>
    </Show>
    <Show when={!props.loading && !props.error && props.empty}>
      <p class="text-text-weak text-12-regular">{t("assistant.noAdvisors")}</p>
    </Show>
  </>
}
