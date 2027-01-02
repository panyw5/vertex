import { createResource, createSignal, For, Show } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import type { MemoryFile, createAssistantApi } from "@/context/assistant/api"
import { useLanguage } from "@/context/language"
import { AssistantError, fieldClass, useAction } from "./controls"

type Api = ReturnType<typeof createAssistantApi>
export function AssistantMemory(props: { id: string; api: Api }) {
  const { t } = useLanguage()
  const [path, setPath] = createSignal("")
  const [files, { refetch }] = createResource<{ files?: MemoryFile[]; error?: unknown }>(async () => {
    try { return await props.api.memory(props.id) } catch (error) { return { error } }
  })
  return <div class="flex flex-col gap-3">
    <Show when={files.loading && !files.latest}><p role="status">{t("assistant.loadingMemory")}</p></Show>
    <Show when={files()?.error}><AssistantError error={files()?.error} retry={() => { void refetch() }} /></Show>
    <Show when={files()?.files}>
      {(entries) => <Show when={entries().length} fallback={<p>{t("assistant.emptyMemory")}</p>}>
        <div role="group" aria-label={t("assistant.memoryFile")} class="flex flex-col gap-1">
          <h2 class="px-2 pb-1 text-13-medium text-text-strong">{t("assistant.memoryFile")}</h2>
          <For each={entries()}>{(entry) => (
            <button
              type="button"
              aria-pressed={path() === entry.path}
              class="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-text-base hover:bg-surface-raised-base-hover aria-pressed:bg-surface-raised-base-active aria-pressed:text-text-strong focus-visible:outline focus-visible:outline-border-focus"
              title={entry.path}
              onClick={() => setPath(entry.path)}
            >
              <Icon name="file" size="small" class="shrink-0 text-icon-weak" />
              <span class="truncate font-mono">{entry.path}</span>
            </button>
          )}</For>
        </div>
        <Show when={path()} keyed>
          {(file) => <MemoryEditor id={props.id} api={props.api} path={file} />}
        </Show>
      </Show>}
    </Show>
  </div>
}

function MemoryEditor(props: { id: string; api: Api; path: string }) {
  const { t } = useLanguage()
  const action = useAction()
  const [draft, setDraft] = createSignal("")
  const [saved, setSaved] = createSignal("")
  const [file, { refetch }] = createResource(async () => {
    try {
      const { content } = await props.api.readFile(props.id, props.path)
      setDraft(content)
      setSaved(content)
      return { ready: true }
    } catch (error) {
      return { error }
    }
  })
  const tooBig = () => new TextEncoder().encode(draft()).length > 512 * 1024
  return <>
    <Show when={file.loading}><p role="status">{t("assistant.loadingMemory")}</p></Show>
    <Show when={file()?.error}><AssistantError error={file()?.error} retry={() => { void refetch() }} /></Show>
    <Show when={file()?.ready}>
      <textarea class={`${fieldClass} min-h-48 resize-y rounded-lg bg-surface-base font-mono`} aria-label={props.path} value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <Show when={tooBig()}><p role="alert">{t("assistant.memoryLimit")}</p></Show>
      <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
      <div class="flex items-center gap-2">
        <Button size="small" variant="primary" disabled={action.state.busy || tooBig() || draft() === saved()} onClick={() => void action.run(async () => {
          const content = draft()
          await props.api.saveFile(props.id, props.path, content)
          setSaved(content)
        })}>{t("assistant.save")}</Button>
        <Show when={action.state.saved && draft() === saved()}><span role="status">{t("assistant.saved")}</span></Show>
      </div>
    </Show>
  </>
}
