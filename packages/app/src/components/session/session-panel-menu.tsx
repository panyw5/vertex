import { Button } from "@opencode-ai/ui/button"
import { Icon } from "@opencode-ai/ui/icon"
import { Keybind } from "@opencode-ai/ui/keybind"
import { Popover } from "@opencode-ai/ui/popover"
import { createSignal, For, Show, type ComponentProps } from "solid-js"
import { formatKeybind, useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { assistantPanels } from "@/context/assistant/panels"

export const sessionPanelTriggerClass = "titlebar-icon w-10 h-8 !gap-0 p-0 box-border"

export function SessionPanelTriggerIcon(props: { active?: boolean }) {
  return (
    <>
      <Icon name={props.active ? "layout-right-partial" : "layout-right"} size="normal" />
      <Icon name="chevron-down" size="small" class="!size-3" />
    </>
  )
}

type Panel = {
  id: "fileTree" | "filePreview" | "review" | "git"
  icon: ComponentProps<typeof Icon>["name"]
  opened: () => boolean
  toggle: () => void
}

export function SessionPanelMenu(props: { panels: Panel[] }) {
  const assistant = useLayout().assistantPanel
  const language = useLanguage()
  const command = useCommand()
  const [open, setOpen] = createSignal(false)
  let root: HTMLDivElement | undefined
  let list: HTMLDivElement | undefined
  const focusFirst = () => {
    setOpen(true)
    queueMicrotask(() => list?.querySelector("button")?.focus({ preventScroll: true }))
  }

  return (
    <div ref={root} data-slot="session-panel-actions" class="hidden md:flex items-center shrink-0">
      <Popover
        open={open()}
        onOpenChange={setOpen}
        placement="bottom-end"
        triggerAs={Button}
        triggerProps={{
          variant: "ghost",
          class: sessionPanelTriggerClass + " data-[expanded]:bg-surface-raised-base-active",
          "aria-label": language.t(assistant.enabled() ? "assistant.panelMenu" : "session.panel.reviewAndFiles"),
          onKeyDown: (event: KeyboardEvent) => {
            if (event.key !== "ArrowDown" && event.key !== "Enter" && event.key !== " ") return
            event.preventDefault()
            focusFirst()
          },
        }}
        trigger={<SessionPanelTriggerIcon active={assistant.enabled() ? assistant.opened() : props.panels.some((panel) => panel.opened())} />}
        class="[&>[data-slot=popover-body]]:p-0"
      >
        <div ref={list} data-slot="session-panel-menu" class="flex flex-col gap-0.5 p-1">
          <Show when={assistant.enabled()}>
            <For each={assistantPanels}>
              {(panel) => {
                const selected = () => assistant.opened() && assistant.tab() === panel.value
                return (
                  <Button
                    variant="ghost"
                    class="!justify-start w-full !gap-2 !px-2"
                    data-action={`assistant-panel-${panel.value}`}
                    aria-pressed={selected()}
                    onClick={(event: MouseEvent) => {
                      if (selected()) assistant.toggle()
                      else assistant.select(panel.value)
                      if (event.detail === 0) root?.querySelector("button")?.focus({ preventScroll: true })
                      setOpen(false)
                    }}
                  >
                    <Icon name={panel.icon} size="small" />
                    <span class="flex-1 text-left">{language.t(panel.label)}</span>
                    <span class="flex size-4 items-center justify-center" aria-hidden="true">
                      <Show when={selected()}><Icon name="check-small" size="small" /></Show>
                    </span>
                  </Button>
                )
              }}
            </For>
          </Show>
          <For each={assistant.enabled() ? [] : props.panels}>
            {(panel) => {
              const keybind = () => (panel.id === "git" ? undefined : command.keybind(`${panel.id}.toggle`))
              return (
                <Button
                  variant="ghost"
                  class="!justify-start w-full !gap-2 !px-2 hover:!bg-[color-mix(in_srgb,var(--text-strong)_12%,transparent)] focus-visible:!bg-[color-mix(in_srgb,var(--text-strong)_12%,transparent)] active:!bg-[color-mix(in_srgb,var(--text-strong)_18%,transparent)]"
                  data-action={`session-${panel.id}-toggle`}
                  aria-pressed={panel.opened()}
                  onClick={(event: MouseEvent) => {
                    panel.toggle()
                    if (event.detail === 0) root?.querySelector("button")?.focus({ preventScroll: true })
                    setOpen(false)
                  }}
                >
                  <Icon name={panel.icon} size="small" />
                  <span class="flex-1 text-left">
                    {panel.id === "git" ? language.t("session.git.title") : language.t(`command.${panel.id}.toggle`)}
                  </span>
                  <Show when={keybind()}>
                    {(bind) => <Keybind aria-hidden="true">{formatKeybind(bind(), language.t)}</Keybind>}
                  </Show>
                  <span class="flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                    <Show when={panel.opened()}>
                      <Icon name="check-small" size="small" />
                    </Show>
                  </span>
                </Button>
              )
            }}
          </For>
        </div>
      </Popover>
    </div>
  )
}
