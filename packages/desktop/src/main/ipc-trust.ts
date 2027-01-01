import { BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from "electron"

function trustedWindowForPage(event: IpcMainInvokeEvent | IpcMainEvent, page: string) {
  if (event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null
  const url = event.senderFrame.url.split(/[?#]/, 1)[0]
  const dev = process.env.ELECTRON_RENDERER_URL
  if (url !== `oc://renderer/${page}` && !(dev && url === new URL(page, dev).href)) return null
  return BrowserWindow.fromWebContents(event.sender)
}

export function trustedRendererWindow(event: IpcMainInvokeEvent) {
  return trustedWindowForPage(event, "index.html")
}

export function trustedActivityIslandWindow(event: IpcMainInvokeEvent | IpcMainEvent) {
  return trustedWindowForPage(event, "activity-island.html")
}
