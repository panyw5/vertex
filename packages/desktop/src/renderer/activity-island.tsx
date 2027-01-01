import { render } from "solid-js/web"
import { StandaloneActivityIsland } from "@opencode-ai/app/activity-island"
import type { IslandPanelApi } from "@opencode-ai/app/activity-island/protocol"

declare global {
  interface Window {
    activityIslandApi?: IslandPanelApi
  }
}

const root = document.getElementById("root")
const api = window.activityIslandApi

if (root && api) {
  render(() => <StandaloneActivityIsland api={api} />, root)
} else {
  console.error("[activity-island] standalone entry missing root or activityIslandApi")
}
