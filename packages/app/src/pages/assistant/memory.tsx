import { createResource, createSignal, For, Show } from "solid-js"
import { Button } from "@opencode-ai/ui/button"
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
          <span class="pb-1 text-12-medium">{t("assistant.memoryFile")}</span>
          <For each={entries()}>{(entry) => (
            <button
              type="button"
              aria-pressed={path() === entry.path}
              class="truncate rounded-md px-2 py-1.5 text-left font-mono text-text-base hover:bg-surface-raised-base-hover aria-pressed:bg-surface-inset-base aria-pressed:text-text-strong focus-visible:outline focus-visible:outline-border-focus"
              title={entry.path}
              onClick={() => setPath(entry.path)}
            >{entry.path}</button>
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
      <textarea class={`${fieldClass} min-h-48 resize-y font-mono`} aria-label={props.path} value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
      <Show when={tooBig()}><p role="alert">{t("assistant.memoryLimit")}</p></Show>
      <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
      <div class="flex items-center gap-2">
        <Button variant="primary" disabled={action.state.busy || tooBig() || draft() === saved()} onClick={() => void action.run(async () => {
          const content = draft()
          await props.api.saveFile(props.id, props.path, content)
          setSaved(content)
        })}>{t("assistant.save")}</Button>
        <Show when={action.state.saved && draft() === saved()}><span role="status">{t("assistant.saved")}</span></Show>
      </div>
    </Show>
  </>
}
