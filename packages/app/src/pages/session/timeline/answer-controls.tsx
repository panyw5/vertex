import { createMediaQuery } from "@solid-primitives/media"
import type { AssistantMessage, Part } from "@opencode-ai/sdk/v2"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Icon, isIconName } from "@opencode-ai/ui/icon"
import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createMemo, createRoot, For, onCleanup, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { answerActions, answerBusy, cancelAnswers, runAnswer } from "@/extensions/answer-actions"
import { usePanelOpen } from "@/extensions/panel-open"
import { assistantCopySummary, completedAnswer } from "./model"

type Action = ReturnType<typeof answerActions>[number]

// A timeline owns the invocation, not its virtualized row. Scrolling must never cancel a request.
export function createAnswerControls(input: {
  sessionID: string
  sessionKey: string
  active(): boolean
  working(turnID: string): boolean
  messages(turnID: string): AssistantMessage[]
  parts(messageID: string): Part[]
}) {
  const sdk = useSDK()
  const language = useLanguage()
  const open = usePanelOpen()
  const wide = createMediaQuery(usePlatform().platform === "web" ? "(min-width: 1024px)" : "(min-width: 768px)")
  const scope = createMemo(() => JSON.stringify([sdk.url, sdk.directory, input.sessionKey, input.sessionID]))
  const completed = (id: string) => !input.working(id) && completedAnswer(input.messages(id))
  createEffect(() => {
    if (!input.active()) return
    const owner = scope()
    onCleanup(() => cancelAnswers(owner))
  })

  function run(action: Action, turnID: string) {
    const owner = scope()
    const last = completed(turnID)
    if (!input.active() || !last || !wide() || answerBusy(owner, turnID, action.extensionID, action.id)) return
    const snapshot = () => assistantCopySummary(input.messages(turnID), input.parts)
    const { text, partID } = snapshot()
    if (!text || !partID) return
    const valid = () => {
      if (!input.active() || owner !== scope() || last !== completed(turnID)) return false
      const current = snapshot()
      return current.partID === partID && current.text === text
    }
    const dispose = createRoot((dispose) => {
      createEffect(() => {
        if (!valid()) cancelAnswers(owner, turnID)
      })
      return dispose
    })
    void runAnswer({
      scope: owner,
      extensionID: action.extensionID,
      id: action.id,
      directory: sdk.directory,
      sessionID: input.sessionID,
      turnID,
      text,
      valid,
      open(id, options) {
        if (!wide()) throw new DOMException("Sidebar unavailable", "PanelUnavailableError")
        open(action.extensionID, id, options)
      },
    })
      .catch((error) => {
        if (error?.name === "AbortError" || !valid()) return
        console.warn("[answer-action] failed", action.extensionID, action.id, error?.name)
        showToast({
          variant: "error",
          title: action.title,
          description: language.t(
            error?.name === "PanelUnavailableError" ? "extensions.answer.unavailable" : "extensions.answer.failed",
          ),
        })
      })
      .finally(dispose)
  }

  const actions = createMemo(() => answerActions())
  const label = (item: Action) =>
    actions().some((other) => other !== item && other.title === item.title)
      ? `${item.title} (${item.extensionID})`
      : item.title
  return function AnswerControls(props: { turnID: string }) {
    const busy = (item: Action) => answerBusy(scope(), props.turnID, item.extensionID, item.id)
    return (
      <Show when={wide() && actions().length > 0 && completed(props.turnID)}>
        <For each={actions().slice(0, 1)}>
          {(item) => (
            <button
              type="button"
              data-slot="answer-action"
              aria-label={label(item)}
              title={label(item)}
              class="inline-flex h-6 max-w-32 items-center gap-1 rounded-md px-1.5 text-12-medium text-text-weak hover:bg-surface-base-hover hover:text-text-strong focus-visible:outline disabled:opacity-60"
              aria-busy={busy(item)}
              disabled={busy(item)}
              onClick={() => run(item, props.turnID)}
            >
              {isIconName(item.icon) && <Icon name={item.icon} size="small" />}
              <span class="truncate">
                {item.title}
                {busy(item) && "…"}
              </span>
            </button>
          )}
        </For>
        <Show when={actions().length > 1}>
          <DropdownMenu placement="bottom-start" gutter={4}>
            <DropdownMenu.Trigger class="size-6 text-text-weak" aria-label={language.t("common.moreOptions")}>
              •••
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content>
                <For each={actions().slice(1)}>
                  {(item) => (
                    <DropdownMenu.Item disabled={busy(item)} onSelect={() => run(item, props.turnID)}>
                      <DropdownMenu.ItemLabel>
                        {label(item)}
                        {busy(item) && "…"}
                      </DropdownMenu.ItemLabel>
                    </DropdownMenu.Item>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </Show>
      </Show>
    )
  }
}
