import { createMemo, createSignal, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import type { createAssistantApi } from "@/context/assistant/api"
import { useLanguage } from "@/context/language"
import { AssistantError, fieldClass, useAction, useLocalRequest } from "./controls"

type Api = ReturnType<typeof createAssistantApi>
type Scope = { id: string; api: Api }

export function AssistantMemory(props: Scope) {
  const scope = createMemo(() => ({ id: props.id, api: props.api }))
  return <Show when={scope()} keyed>{(current) => <MemoryFiles {...current} />}</Show>
}

function MemoryFiles(props: Scope) {
  const { t } = useLanguage()
  const [path, setPath] = createSignal("")
  const files = useLocalRequest(() => props.id, (id) => props.api.memory(id))
  return <div class="flex flex-col gap-3">
    <Show when={files.state().loading}><p role="status">{t("assistant.loadingMemory")}</p></Show>
    <Show when={files.state().error}><AssistantError error={files.state().error} retry={files.retry} /></Show>
    <Show when={files.state().value?.files}>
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
          {(file) => <MemoryFile id={props.id} api={props.api} path={file} />}
        </Show>
      </Show>}
    </Show>
  </div>
}

function MemoryFile(props: Scope & { path: string }) {
  const { t } = useLanguage()
  const file = useLocalRequest(() => props.path, (path) => props.api.readFile(props.id, path))
  return <>
    <Show when={file.state().loading}><p role="status">{t("assistant.loadingMemory")}</p></Show>
    <Show when={file.state().error}><AssistantError error={file.state().error} retry={file.retry} /></Show>
    <Show when={file.state().value} keyed>
      {(result) => <MemoryEditor id={props.id} api={props.api} path={props.path} content={result.content} />}
    </Show>
  </>
}

function MemoryEditor(props: Scope & { path: string; content: string }) {
  const { t } = useLanguage()
  const action = useAction()
  const [text, setText] = createStore({ draft: props.content, saved: props.content })
  const tooBig = () => new TextEncoder().encode(text.draft).length > 512 * 1024
  return <>
    <textarea class={`${fieldClass} min-h-48 resize-y rounded-lg bg-surface-base font-mono`} aria-label={props.path} value={text.draft} onInput={(event) => setText("draft", event.currentTarget.value)} />
    <Show when={tooBig()}><p role="alert">{t("assistant.memoryLimit")}</p></Show>
    <Show when={action.state.error}><AssistantError error={action.state.error} /></Show>
    <div class="flex items-center gap-2">
      <Button size="small" variant="primary" disabled={action.state.busy || tooBig() || text.draft === text.saved} onClick={() => void action.run(async (isActive) => {
        const content = text.draft
        await props.api.saveFile(props.id, props.path, content)
        if (isActive()) setText("saved", content)
      })}>{t("assistant.save")}</Button>
      <Show when={action.state.saved && text.draft === text.saved}><span role="status">{t("assistant.saved")}</span></Show>
    </div>
  </>
}
