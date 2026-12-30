import { Tooltip } from "@opencode-ai/ui/tooltip"
import { createMemo, For, Show, type Accessor, type JSX } from "solid-js"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import type { ExtensionCommandSource } from "@/extensions/context"
import {
  invokeStatusItemCommand,
  statusItems,
  statusItemToneDotClass,
  type StatusItemEntry,
} from "@/extensions/status-items"

export type ExtensionStatusItemsViewProps = {
  items: Accessor<StatusItemEntry[]>
  groupLabel: Accessor<string>
  trigger: (id: string, source?: ExtensionCommandSource) => void
}

function StatusItemPillContent(props: { item: StatusItemEntry }): JSX.Element {
  const dotClass = () => statusItemToneDotClass(props.item.tone)
  return (
    <>
      <Show when={dotClass()}>
        {(cls) => (
          <span
            data-slot="extension-status-dot"
            data-tone={props.item.tone}
            aria-hidden="true"
            class={`size-1.5 shrink-0 rounded-full ${cls()}`}
          />
        )}
      </Show>
      <span data-slot="extension-status-text" class="min-w-0 truncate">
        {props.item.text}
      </span>
    </>
  )
}

export function ExtensionStatusItemsView(props: ExtensionStatusItemsViewProps): JSX.Element {
  return (
    <Show when={props.items().length > 0}>
      <div
        data-component="extension-status-items"
        role="group"
        aria-label={props.groupLabel()}
        class="hidden lg:flex items-center gap-1 shrink-0"
      >
        <For each={props.items()}>
          {(item) => {
            const clickable = () => Boolean(item.commandID)
            const tooltip = () => item.tooltip ?? ""
            return (
              <Tooltip
                placement="bottom"
                inactive={!tooltip()}
                contentClass="whitespace-pre-line break-words"
                value={tooltip()}
              >
                <Show
                  when={clickable()}
                  fallback={
                    <button
                      type="button"
                      disabled
                      data-slot="extension-status-item"
                      data-extension-id={item.extensionID}
                      data-status-item-id={item.id}
                      data-tone={item.tone}
                      data-clickable="false"
                      aria-label={item.title}
                      class="inline-flex h-[24px] max-w-[160px] items-center gap-1.5 rounded-md border border-border-weak-base bg-surface-panel px-2 text-12-regular text-text-base cursor-default disabled:opacity-100 pointer-events-none"
                    >
                      <StatusItemPillContent item={item} />
                    </button>
                  }
                >
                  <button
                    type="button"
                    data-slot="extension-status-item"
                    data-extension-id={item.extensionID}
                    data-status-item-id={item.id}
                    data-tone={item.tone}
                    data-clickable="true"
                    aria-label={item.title}
                    class="inline-flex h-[24px] max-w-[160px] items-center gap-1.5 rounded-md border border-border-weak-base bg-surface-panel px-2 text-12-regular text-text-strong transition-colors hover:bg-surface-raised-base-hover active:bg-surface-raised-base-active cursor-pointer"
                    onClick={() => invokeStatusItemCommand(item, props.trigger)}
                  >
                    <StatusItemPillContent item={item} />
                  </button>
                </Show>
              </Tooltip>
            )
          }}
        </For>
      </div>
    </Show>
  )
}

export function TitlebarStatusItems(): JSX.Element {
  const command = useCommand()
  const language = useLanguage()
  const items = createMemo(() => statusItems())
  return (
    <ExtensionStatusItemsView
      items={items}
      groupLabel={() => language.t("extensions.statusItems.group")}
      trigger={(id, source) => command.trigger(id, source)}
    />
  )
}
