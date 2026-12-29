import { createMediaQuery } from "@solid-primitives/media"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { useSessionLayout } from "@/pages/session/session-layout"
import { openSessionExtensionPanel, type PanelOpenOptions } from "./panel-open-request"
import { extensionPanelScope } from "./panel-registry"

export function usePanelOpen(): (extensionID: string, id: string, options: PanelOpenOptions) => void {
  const platform = usePlatform()
  const server = useServer()
  const { sessionKey, tabs, view } = useSessionLayout()
  // Match the session page's desktop breakpoint. The invocation owner checks
  // that its source is still current before calling this synchronous commit.
  const available = createMediaQuery(platform.platform === "web" ? "(min-width: 1024px)" : "(min-width: 768px)")

  return (extensionID, id, options) => {
    const currentTabs = tabs()
    const requested = openSessionExtensionPanel({
      extensionID,
      id,
      options,
      scope: extensionPanelScope(server.key, sessionKey()),
      available: available(),
      selectTab: (tab) => void currentTabs.open(tab),
      reveal: () => view().filePreview.open(),
    })
    // The controlled tab strip can briefly select its first trigger while the
    // new one is registering. Reconcile after the open batch, not on a timer.
    if (currentTabs.active() !== requested && currentTabs.all().includes(requested)) {
      console.debug("[extension-panel] restoring requested selection after trigger registration", extensionID, id)
      currentTabs.setActive(requested)
    }
  }
}
