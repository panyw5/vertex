import { createEffect, createMemo, createSignal, on, onCleanup, Show, type ParentProps } from "solid-js"
import { createStore } from "solid-js/store"
import { Select } from "@opencode-ai/ui/select"
import { Button } from "@opencode-ai/ui/button"
import { CHANNEL_LABELS, ChannelIcon, loadLocalAgentToggles, readyChannels } from "@/components/session-channel-picker"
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
  let active = true
  onCleanup(() => { active = false })
  const run = async (action: (isActive: () => boolean) => Promise<void>) => {
    if (!active || state.busy) return
    set({ busy: true, error: undefined, saved: false })
    try {
      await action(() => active)
      if (active) set("saved", true)
    } catch (error) {
      if (active) set("error", error)
    } finally {
      if (active) set("busy", false)
    }
  }
  return { state, run, clearSaved: () => set("saved", false) }
}

export function useLocalRequest<Key, Value>(source: () => Key | undefined, load: (key: Key) => Promise<Value>) {
  const [state, setState] = createSignal<{ loading: boolean; value?: Value; error?: unknown }>({ loading: true })
  let version = 0
  let disposed = false
  onCleanup(() => { disposed = true })

  const request = async (key: Key | undefined) => {
    if (disposed) return
    const id = ++version
    const current = () => !disposed && id === version && source() === key
    setState({ loading: key !== undefined })
    if (key === undefined) return
    try {
      const value = await load(key)
      if (current()) setState({ loading: false, value })
    } catch (error) {
      if (current()) setState({ loading: false, error })
    }
  }

  createEffect(on(source, (key) => { void request(key) }))
  return { state, retry: () => { void request(source()) } }
}

export function useAdvisorChoices() {
  const store = useAssistants()
  const platform = usePlatform()
  return useLocalRequest(store.api, async () => {
    const [config, toggles] = await Promise.all([
      store.sessionClient().global.config.get({ throwOnError: true }),
      loadLocalAgentToggles(platform.cliAgents),
    ])
    return readyChannels(config.data, toggles)
  })
}

type Choice = { id: Binding["advisor"] | "same-as-brain"; label: string }

export function BindingOptions(props: { binding?: Binding; disabled?: boolean; onChange: (binding: Binding) => void }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const advisor = () => props.binding?.advisor
  const model = () => props.binding?.model
  const target = createMemo(on([store.api, advisor, model], ([api, advisor, model]) => api && advisor ? { advisor, model } : undefined))
  const discovery = useLocalRequest(target, async (target) => {
    const { data } = await store.sessionClient().agentBackend.channelOptions(target, { throwOnError: true })
    return data
  })
  const fields = [
    { key: "model", label: "prompt.channel.model", options: () => discovery.state().value?.models },
    { key: "mode", label: "prompt.channel.mode", options: () => discovery.state().value?.modes },
    { key: "reasoning", label: "assistant.reasoning", options: () => discovery.state().value?.reasoningLevels },
  ] as const
  return <Show when={props.binding}>
    <div class="flex min-w-0 flex-col gap-2">
      <Show when={discovery.state().loading}><p role="status" class="text-12-regular text-text-weak">{t("prompt.channel.loading")}</p></Show>
      <Show when={discovery.state().error}><AssistantError error={discovery.state().error} retry={discovery.retry} /></Show>
      {fields.map((field) => {
        const selected = () => props.binding?.[field.key]
        const options = () => {
          const values = field.options() ?? []
          const value = selected()
          return [{ id: "", name: t("common.default") }, ...(value && !values.some((x) => x.id === value) ? [{ id: value, name: value }] : []), ...values]
        }
        return <Show when={field.options()?.length || selected()}>
          <div class="flex min-w-0 flex-col gap-1">
            <span class="text-12-medium text-text-base">{t(field.label)}</span>
            <Select triggerVariant="field" triggerProps={{ "aria-label": t(field.label) }} options={options()}
              disabled={props.disabled || discovery.state().loading} current={options().find((x) => x.id === (selected() ?? ""))}
              value={(x) => `option:${x.id}`} label={(x) => x.name} onSelect={(value) => {
                const binding = props.binding
                if (!binding || !value || (binding[field.key] ?? "") === value.id) return
                props.onChange({ ...binding, ...(field.key === "model" ? { reasoning: undefined } : {}), [field.key]: value.id || undefined })
              }} />
          </div>
        </Show>
      })}
    </div>
  </Show>
}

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
  const render = (choice: Choice) => (
    <span class="flex min-w-0 items-center gap-2">
      <Show when={choice.id !== "same-as-brain"}>
        <ChannelIcon id={choice.id} class="size-4 shrink-0" />
      </Show>
      <span class="truncate">{choice.label}</span>
    </span>
  )
  return (
    <div class="flex min-w-0 flex-col gap-1">
      <span class="text-12-medium text-text-base">{props.label}</span>
      <Select
        aria-label={props.label}
        triggerProps={{ "aria-label": props.label }}
        triggerVariant="field"
        contentStyle={{
          "--select-list-max-height": "max(0px, min(55dvh, calc(var(--kb-popper-content-available-height, 100dvh - 24px) - 14px)))",
        }}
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
