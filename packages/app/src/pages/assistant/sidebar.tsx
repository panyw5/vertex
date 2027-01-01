import { createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { A, useLocation } from "@solidjs/router"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { Icon } from "@opencode-ai/ui/icon"
import { IconButton } from "@opencode-ai/ui/icon-button"
import { Popover } from "@opencode-ai/ui/popover"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant } from "@/context/assistant/api"
import { RailTooltip } from "../layout/rail-tooltip"
import { AssistantError } from "./controls"
import { CreateAssistantDialog } from "./create-dialog"

export function AssistantAvatar(props: { assistant: Assistant; large?: boolean }) {
  const initials = () => Array.from(props.assistant.name.trim()).slice(0, 2).join("").toUpperCase()
  const avatar = () => {
    const value = props.assistant.avatar
    // The contract permits avatar JSON but does not define a schema.
    return typeof value === "string" && Array.from(value).length <= 4 ? value : initials()
  }
  return (
    <span
      aria-hidden="true"
      class="grid shrink-0 place-items-center rounded-lg border border-border-interactive-selected bg-surface-interactive-weak text-text-strong"
      classList={{ "size-10 text-16-medium": props.large, "size-6 text-11-medium": !props.large }}
    >
      {avatar()}
    </span>
  )
}

const rowClass =
  "flex min-w-0 items-center gap-2 px-3 py-2 rounded-md text-text-base hover:bg-surface-base-hover transition-colors focus-visible:outline focus-visible:outline-border-focus"

export function AssistantRailEntry(props: { mobile?: boolean }) {
  const { t } = useLanguage()
  const store = useAssistants()
  const dialog = useDialog()
  const layout = useLayout()
  const location = useLocation()
  const primary = createMemo(() => store.state.list.some((assistant) => assistant.primary))
  const assistants = createMemo(() =>
    store.state.list
      .filter((assistant) => !assistant.settings.hidden)
      .sort((a, b) => Number(b.primary) - Number(a.primary)),
  )
  const [menuOpen, setMenuOpen] = createSignal(false)
  let closeTimer: number | undefined

  const clearCloseTimer = () => {
    window.clearTimeout(closeTimer)
    closeTimer = undefined
  }
  const changeOpen = (open: boolean) => {
    clearCloseTimer()
    setMenuOpen(open)
  }
  const handleMenuMouseEnter = (event: PointerEvent) => {
    if (!props.mobile && event.pointerType === "mouse") changeOpen(true)
  }
  const handleMenuMouseLeave = (event: PointerEvent) => {
    if (props.mobile || event.pointerType !== "mouse" || !menuOpen()) return
    clearCloseTimer()
    closeTimer = window.setTimeout(() => changeOpen(false), 200)
  }
  onCleanup(clearCloseTimer)

  const select = () => {
    changeOpen(false)
    if (props.mobile) layout.mobileSidebar.hide()
  }
  const create = (primary: boolean) => {
    select()
    dialog.show(() => <CreateAssistantDialog primary={primary} />)
  }

  return (
    <RailTooltip mobile={props.mobile} title={t("assistant.title")} inactive={menuOpen()}>
      <Popover
        open={menuOpen()}
        onOpenChange={changeOpen}
        placement={props.mobile ? "bottom" : "right"}
        triggerAs={IconButton}
        triggerProps={{
          icon: "robot",
          variant: "ghost",
          size: "large",
          "data-action": "assistant-open",
          "aria-label": t("assistant.title"),
          classList: { "bg-surface-base-active": location.pathname.startsWith("/assistant/") },
          onPointerEnter: handleMenuMouseEnter,
          onPointerLeave: handleMenuMouseLeave,
        }}
      >
        <div
          data-component="assistant-rail-menu"
          class="flex max-h-72 w-max min-w-[160px] max-w-[min(280px,calc(100vw-24px))] flex-col gap-1 overflow-y-auto p-2"
          onPointerEnter={handleMenuMouseEnter}
          onPointerLeave={handleMenuMouseLeave}
        >
          <Switch>
            <Match when={store.state.error}>
              <AssistantError error={store.state.error} retry={store.refresh}>
                {t("assistant.unavailable")}
              </AssistantError>
            </Match>
            <Match when={store.state.loading}>
              <p role="status" class="px-3 py-2 text-14-regular text-text-weak">
                {t("assistant.loading")}
              </p>
            </Match>
            <Match when={!primary()}>
              <button type="button" class={rowClass} onClick={() => create(true)}>
                <Icon name="plus-small" class="size-5 shrink-0" />
                <span class="flex-1 text-left text-14-regular">{t("assistant.setup")}</span>
              </button>
            </Match>
            <Match when={primary()}>
              <For each={assistants()}>
                {(assistant) => (
                  <A
                    href={`/assistant/${encodeURIComponent(assistant.id)}`}
                    end
                    activeClass="bg-surface-base-active"
                    class={rowClass}
                    onClick={select}
                  >
                    <AssistantAvatar assistant={assistant} />
                    <span class="min-w-0 flex-1 truncate text-left text-14-regular">{assistant.name}</span>
                    <Show when={assistant.primary}>
                      <span class="shrink-0 text-11-regular text-text-weak">{t("assistant.primary")}</span>
                    </Show>
                  </A>
                )}
              </For>
              <button type="button" class={rowClass} onClick={() => create(false)}>
                <Icon name="plus-small" class="size-5 shrink-0" />
                <span class="flex-1 text-left text-14-regular">{t("assistant.new")}</span>
              </button>
            </Match>
          </Switch>
        </div>
      </Popover>
    </RailTooltip>
  )
}
