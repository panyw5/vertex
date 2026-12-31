import { createEffect, createMemo, getOwner, onCleanup, runWithOwner, type JSX } from "solid-js"
import { insert } from "solid-js/web"

export function mountPopupPortalContainer(
  popup: Pick<Window, "closed" | "document">,
  mount: Node,
): { container: HTMLDivElement; cleanup: () => void } | undefined {
  if (popup.closed) {
    console.debug("[activity-island] portal mount skipped reason=popup-closed")
    return
  }
  const container = popup.document.createElement("div")
  try {
    mount.appendChild(container)
    console.debug("[activity-island] portal mounted")
  } catch (error) {
    console.warn(`[activity-island] portal mount failed error=${String(error)}`)
    return
  }
  return {
    container,
    cleanup() {
      if (popup.closed) {
        console.debug("[activity-island] portal cleanup skipped reason=popup-closed")
        return
      }
      if (container.parentNode !== mount) {
        console.debug("[activity-island] portal cleanup skipped reason=detached")
        return
      }
      try {
        mount.removeChild(container)
        console.debug("[activity-island] portal cleaned up")
      } catch (error) {
        console.warn(`[activity-island] portal cleanup failed error=${String(error)}`)
      }
    },
  }
}

/**
 * Mounts Solid children into a popup window's DOM node and tolerates the popup
 * already being closed or unloaded during cleanup. Standard `<Portal>` calls
 * `el.removeChild(container)` unconditionally, which throws a cross-realm
 * DOMException when the popup tears down — Solid's `castError` turns that into
 * `Error: Unknown error` and aborts the active `batch()` flush.
 */
export function PopupPortal(props: { popup: Window; mount: Node; children: JSX.Element }) {
  const owner = getOwner()
  createEffect(() => {
    const handle = mountPopupPortalContainer(props.popup, props.mount)
    if (!handle) return
    const content = runWithOwner(owner, () => createMemo(() => props.children))
    insert(handle.container, content)
    onCleanup(handle.cleanup)
  })
  return null
}
