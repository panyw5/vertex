import { contextBridge, ipcRenderer } from "electron"
import type {
  IslandAction,
  IslandActionResult,
  IslandPanelApi,
  IslandSnapshot,
  IslandSurfaceState,
  IslandWindowState,
} from "@opencode-ai/app/activity-island/protocol"

const api: IslandPanelApi = {
  getInitialState: () =>
    ipcRenderer.invoke("activity-island:panel-init") as Promise<{
      snapshot: IslandSnapshot | null
      windowState: IslandWindowState
    }>,
  onSnapshot: (listener) => {
    const handler = (_event: unknown, snapshot: IslandSnapshot) => listener(snapshot)
    ipcRenderer.on("activity-island:snapshot", handler)
    return () => ipcRenderer.removeListener("activity-island:snapshot", handler)
  },
  onWindowState: (listener) => {
    const handler = (_event: unknown, state: IslandWindowState) => listener(state)
    ipcRenderer.on("activity-island:window-state", handler)
    return () => ipcRenderer.removeListener("activity-island:window-state", handler)
  },
  onActionResult: (listener) => {
    const handler = (_event: unknown, result: IslandActionResult) => listener(result)
    ipcRenderer.on("activity-island:action-result", handler)
    return () => ipcRenderer.removeListener("activity-island:action-result", handler)
  },
  updateSurface: (surface: IslandSurfaceState) => ipcRenderer.invoke("activity-island:surface", surface),
  dispatchAction: (action: IslandAction) => ipcRenderer.invoke("activity-island:panel-action", action),
  log: (level, message) => ipcRenderer.send("activity-island:panel-log", level, message),
}

contextBridge.exposeInMainWorld("activityIslandApi", api)
