import { ContextMenu } from "@opencode-ai/ui/context-menu"
import { DropdownMenu } from "@opencode-ai/ui/dropdown-menu"
import { Icon, isIconName, type IconProps } from "@opencode-ai/ui/icon"
import { createMemo, For, Show, type Accessor, type JSX } from "solid-js"
import { useLanguage } from "@/context/language"
import type { MenuTargetKind } from "./context"
import { menuActions, type MenuActionItem, type RunMenuInput } from "./menu-actions"
import {
  buildExtensionMenuNodes,
  invokeExtensionMenuItem,
  type ExtensionMenuSnapshot,
} from "./menu-section-model"

export {
  buildExtensionMenuNodes,
  groupExtensionMenuItems,
  invokeExtensionMenuItem,
  type ExtensionMenuGroup,
  type ExtensionMenuNode,
  type ExtensionMenuSnapshot,
  type InvokeExtensionMenuDeps,
} from "./menu-section-model"

export type ExtensionMenuGroupViewProps = {
  items: Accessor<MenuActionItem[]>
  snapshot: Accessor<ExtensionMenuSnapshot | undefined>
  groupLabel: Accessor<string>
  failedLabel: Accessor<string>
  variant?: "context" | "dropdown"
  run?: (input: RunMenuInput) => Promise<void>
  cancel?: (scope: string, key?: string) => void
  toast?: (input: { variant: "error"; title: string; description: string }) => unknown
}

function MenuItemIcon(props: { icon?: string }): JSX.Element {
  return (
    <Show when={isIconName(props.icon)}>
      <span class="flex shrink-0 text-icon-base">
        <Icon name={props.icon as IconProps["name"]} size="small" />
      </span>
    </Show>
  )
}

export function ExtensionMenuGroupView(props: ExtensionMenuGroupViewProps): JSX.Element {
  const nodes = createMemo(() => buildExtensionMenuNodes(props.items(), Boolean(props.snapshot())))
  const onSelect = (item: MenuActionItem) => {
    void invokeExtensionMenuItem(item, props.snapshot(), {
      run: props.run,
      cancel: props.cancel,
      toast: props.toast,
      failedMessage: props.failedLabel,
    })
  }

  if (props.variant === "dropdown") {
    const renderItem = (item: MenuActionItem) => (
      <DropdownMenu.Item
        data-action="extension-menu-item"
        data-extension-id={item.extensionID}
        data-menu-id={item.id}
        onSelect={() => onSelect(item)}
      >
        <Show when={isIconName(item.icon)}>
          <DropdownMenu.Icon>
            <MenuItemIcon icon={item.icon} />
          </DropdownMenu.Icon>
        </Show>
        <DropdownMenu.ItemLabel>{item.title}</DropdownMenu.ItemLabel>
      </DropdownMenu.Item>
    )
    return (
      <Show when={nodes().length > 0}>
        <DropdownMenu.Separator data-slot="extension-menu-separator" />
        <DropdownMenu.Group data-slot="extension-menu-group">
          <DropdownMenu.GroupLabel data-slot="extension-menu-group-label">{props.groupLabel()}</DropdownMenu.GroupLabel>
          <For each={nodes()}>
            {(node) =>
              node.kind === "submenu" ? (
                <DropdownMenu.Sub>
                  <DropdownMenu.SubTrigger
                    data-slot="extension-menu-sub-trigger"
                    data-extension-id={node.extensionID}
                  >
                    <span class="min-w-0 flex-1 truncate">{node.extensionName}</span>
                    <Icon name="chevron-right" size="small" class="ml-auto shrink-0 text-icon-weak" />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent
                      data-slot="extension-menu-sub-content"
                      data-extension-id={node.extensionID}
                    >
                      <For each={node.items}>{(item) => renderItem(item)}</For>
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              ) : (
                renderItem(node.item)
              )
            }
          </For>
        </DropdownMenu.Group>
      </Show>
    )
  }

  const renderItem = (item: MenuActionItem) => (
    <ContextMenu.Item
      data-action="extension-menu-item"
      data-extension-id={item.extensionID}
      data-menu-id={item.id}
      onSelect={() => onSelect(item)}
    >
      <Show when={isIconName(item.icon)}>
        <ContextMenu.Icon>
          <MenuItemIcon icon={item.icon} />
        </ContextMenu.Icon>
      </Show>
      <ContextMenu.ItemLabel>{item.title}</ContextMenu.ItemLabel>
    </ContextMenu.Item>
  )

  return (
    <Show when={nodes().length > 0}>
      <ContextMenu.Separator data-slot="extension-menu-separator" />
      <ContextMenu.Group data-slot="extension-menu-group">
        <ContextMenu.GroupLabel data-slot="extension-menu-group-label">{props.groupLabel()}</ContextMenu.GroupLabel>
        <For each={nodes()}>
          {(node) =>
            node.kind === "submenu" ? (
              <ContextMenu.Sub>
                <ContextMenu.SubTrigger data-slot="extension-menu-sub-trigger" data-extension-id={node.extensionID}>
                  <span class="min-w-0 flex-1 truncate">{node.extensionName}</span>
                  <Icon name="chevron-right" size="small" class="ml-auto shrink-0 text-icon-weak" />
                </ContextMenu.SubTrigger>
                <ContextMenu.Portal>
                  <ContextMenu.SubContent data-slot="extension-menu-sub-content" data-extension-id={node.extensionID}>
                    <For each={node.items}>{(item) => renderItem(item)}</For>
                  </ContextMenu.SubContent>
                </ContextMenu.Portal>
              </ContextMenu.Sub>
            ) : (
              renderItem(node.item)
            )
          }
        </For>
      </ContextMenu.Group>
    </Show>
  )
}

export type ExtensionMenuSectionProps = {
  kind: MenuTargetKind
  snapshot: Accessor<ExtensionMenuSnapshot | undefined>
  variant?: "context" | "dropdown"
}

export function ExtensionMenuSection(props: ExtensionMenuSectionProps): JSX.Element {
  const language = useLanguage()
  const items = createMemo(() => menuActions(props.kind))
  return (
    <ExtensionMenuGroupView
      items={items}
      snapshot={props.snapshot}
      groupLabel={() => language.t("extensions.menu.group")}
      failedLabel={() => language.t("extensions.menu.failed")}
      variant={props.variant}
    />
  )
}
