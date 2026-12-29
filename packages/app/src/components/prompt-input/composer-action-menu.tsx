import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Icon, isIconName } from "@opencode-ai/ui/icon"
import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createMemo, For, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { cancelComposers, composerActions, composerBusy, runComposer } from "@/extensions/composer-actions"
import { composerTargets } from "@/extensions/composer-target"
import { extensionPanelScope } from "@/extensions/panel-registry"
import { useSessionKey } from "@/pages/session/session-layout"

type Action = ReturnType<typeof composerActions>[number]

export function ComposerActionMenu(props: {
  editor: HTMLDivElement
  capture(): (text: string) => void
  version: object
}) {
  const { params, sessionKey } = useSessionKey()
  const server = useServer()
  const sdk = useSDK()
  const language = useLanguage()
  const scope = createMemo(() => extensionPanelScope(server.key, sessionKey()))
  const target = {
    capture: props.capture,
    ready: () =>
      props.editor.isConnected &&
      !props.editor.closest("[inert], [hidden], [aria-hidden=true]") &&
      props.editor.getClientRects().length > 0,
  }
  // Panels may write even if no extension contributes a toolbar action.
  createEffect(() => {
    const key = scope()
    const release = composerTargets.register(key, target)
    onCleanup(() => {
      release()
      cancelComposers(key)
    })
  })
  const busy = (item: Action) => composerBusy(scope(), item.extensionID, item.id)
  let selected = false
  async function run(item: Action) {
    if (busy(item)) return
    const key = scope()
    const directory = sdk.directory
    selected = true
    const version = props.version
    let committing = false
    const stop = () => {
      if (!committing) cancelComposers(key)
    }
    const editor = props.editor
    editor.addEventListener("beforeinput", stop)
    editor.addEventListener("compositionstart", stop)
    try {
      const insert = composerTargets.capture(key, target)
      await runComposer({
        scope: key,
        directory,
        sessionID: params.id,
        extensionID: item.extensionID,
        id: item.id,
        valid: () =>
          scope() === key && directory === sdk.directory && target.ready() && (committing || props.version === version),
        insertText(text) {
          committing = true
          try {
            insert(text)
          } catch (error) {
            committing = false
            throw error
          }
        },
      })
    } catch (error) {
      if (scope() !== key || (error instanceof Error && error.name === "AbortError")) return
      const changed = error instanceof Error && error.name === "DraftChangedError"
      console.warn(
        "[composer-action] failed",
        item.extensionID,
        item.id,
        error instanceof Error ? error.name : "unknown",
      )
      showToast({
        variant: "error",
        title: item.title,
        description: language.t(changed ? "extensions.composer.changed" : "extensions.composer.failed"),
      })
    } finally {
      editor.removeEventListener("beforeinput", stop)
      editor.removeEventListener("compositionstart", stop)
    }
  }

  const title = () => language.t("extensions.composer.menu")
  return (
    <Show when={composerActions().length}>
      <DropdownMenu placement="top-start" gutter={6} modal={false}>
        <DropdownMenu.Trigger
          type="button"
          data-action="composer-actions"
          aria-label={title()}
          title={title()}
          class="inline-flex size-8 items-center justify-center rounded-full text-text-weak hover:bg-surface-base-hover hover:text-text-strong focus-visible:outline"
          aria-busy={composerActions().some(busy)}
        >
          <Icon name="dot-grid" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            onCloseAutoFocus={(event) => {
              if (selected || document.activeElement === props.editor) event.preventDefault()
              selected = false
            }}
          >
            <For each={composerActions()}>
              {(item) => (
                <DropdownMenu.Item disabled={busy(item)} onSelect={() => void run(item)}>
                  {isIconName(item.icon) && <Icon name={item.icon} size="small" />}
                  <DropdownMenu.ItemLabel>
                    {item.title}
                    {busy(item) && "…"}
                  </DropdownMenu.ItemLabel>
                  <Show when={composerActions().some((other) => other !== item && other.title === item.title)}>
                    <DropdownMenu.ItemDescription>{item.extensionID}</DropdownMenu.ItemDescription>
                  </Show>
                </DropdownMenu.Item>
              )}
            </For>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </Show>
  )
}
