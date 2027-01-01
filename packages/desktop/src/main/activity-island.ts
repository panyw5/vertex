import { app, screen, type BrowserWindow } from "electron"
import { trustedRendererWindow } from "./ipc-trust"
import { write as writeLog } from "./logging"

const islands = new WeakSet<BrowserWindow>()

export function isActivityIsland(win: BrowserWindow) {
  return islands.has(win)
}

// The opener mounts a Solid portal in this same-origin blank document. No
// second app, sidecar connection or request/reply IPC is needed.
export function wireActivityIsland(owner: BrowserWindow) {
  if (process.platform !== "darwin") return
  let panel: BrowserWindow | undefined
  let size: { width: number; height: number } | undefined
  let ignoring = true
  const contents = owner.webContents
  const describe = () => {
    const main = owner.isDestroyed()
      ? "main=destroyed"
      : `mainFocused=${owner.isFocused()} mainVisible=${owner.isVisible()} mainMinimized=${owner.isMinimized()}`
    if (!panel || panel.isDestroyed()) return `${main} panel=none`
    const b = panel.getBounds()
    return `${main} panelFocused=${panel.isFocused()} panelVisible=${panel.isVisible()} panelIgnore=${ignoring} panel=(${b.x},${b.y},${b.width},${b.height})`
  }
  const place = () => {
    if (!panel || !size || panel.isDestroyed()) return
    const display = screen.getPrimaryDisplay()
    const { bounds } = display
    const rawWidth = Math.min(size.width, bounds.width)
    // Keep even width so center alignment never jitters by 1px during morph transitions.
    const width = Math.min(bounds.width, Math.ceil(rawWidth / 2) * 2)
    const height = Math.min(size.height, bounds.height)
    const x = bounds.x + Math.round((bounds.width - width) / 2)
    // Anchor at bounds.y (y=0, menu bar / notch band) so collapsed wings sit flush beside the hardware notch.
    panel.setBounds({ x, y: bounds.y, width, height }, false)
    if (!panel.isVisible()) panel.showInactive()
    const actual = panel.getBounds()
    writeLog("window", `activity-island placed target=(${x},${bounds.y},${width},${height}) actual=(${actual.x},${actual.y},${actual.width},${actual.height})`)
  }
  contents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName !== "vertex-activity") return { action: "allow" }
    if (url !== "about:blank" || panel) return { action: "deny" }
    return {
      action: "allow",
      overrideBrowserWindowOptions: {
        type: "panel",
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        acceptFirstMouse: true,
        skipTaskbar: true,
        movable: false,
        resizable: false,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      },
    }
  })
  contents.on("did-create-window", (win, details) => {
    if (details.frameName !== "vertex-activity") return
    panel = win
    islands.add(win)
    win.webContents.on("will-navigate", (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    // "screen-saver" level sits above the macOS menu bar / notch so the island sits at y=0 without protruding below.
    win.setAlwaysOnTop(true, "screen-saver")
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setIgnoreMouseEvents(true, { forward: true })
    ignoring = true
    win.on("focus", () => writeLog("window", `activity-island panel focus ${describe()}`))
    win.on("blur", () => writeLog("window", `activity-island panel blur ${describe()}`))
    screen.on("display-metrics-changed", place)
    screen.on("display-removed", place)
    screen.on("display-added", place)
    writeLog("window", "activity-island created")
    if (size) place()
    win.once("closed", () => {
      screen.off("display-metrics-changed", place)
      screen.off("display-removed", place)
      screen.off("display-added", place)
      size = undefined
      panel = undefined
      writeLog("window", "activity-island closed")
    })
  })
  contents.ipc.handle("activity-island-size", (event, width: number, height: number) => {
    if (trustedRendererWindow(event) !== owner) return
    if (!Number.isFinite(width) || !Number.isFinite(height)) return
    const next = {
      width: Math.max(1, Math.min(680, Math.ceil(width))),
      height: Math.max(1, Math.min(860, Math.ceil(height))),
    }
    if (size && size.width === next.width && size.height === next.height && panel?.isVisible()) return
    size = next
    if (!panel || panel.isDestroyed()) return
    writeLog("window", `activity-island resize width=${size.width} height=${size.height}`)
    place()
  })
  contents.ipc.handle("activity-island-ignore-mouse", (event, ignore: boolean) => {
    if (trustedRendererWindow(event) !== owner || !panel || panel.isDestroyed()) return
    ignoring = Boolean(ignore)
    panel.setIgnoreMouseEvents(ignoring, ignoring ? { forward: true } : undefined)
    writeLog("window", `activity-island ignore-mouse ignore=${ignoring} ${describe()}`)
  })
  // Hand focus from the island back to the main window. The island is an
  // NSPanel that becomes key when clicked; a plain show() can leave it key
  // (and capturing input) while the main window looks active.
  contents.ipc.handle("activity-island-show-main", (event) => {
    if (trustedRendererWindow(event) !== owner || owner.isDestroyed()) return
    writeLog("window", `activity-island show-main before ${describe()}`)
    if (panel && !panel.isDestroyed()) {
      ignoring = true
      panel.setIgnoreMouseEvents(true, { forward: true })
      if (panel.isFocused()) panel.blur()
    }
    if (owner.isMinimized()) owner.restore()
    owner.show()
    app.focus({ steal: true })
    owner.focus()
    writeLog("window", `activity-island show-main after ${describe()}`)
    setTimeout(() => {
      if (!owner.isDestroyed()) writeLog("window", `activity-island show-main settled ${describe()}`)
    }, 300)
  })
  // The island is a non-activating panel: clicking it while Vertex is in the
  // background makes it the key window without activating the app. A later
  // Cmd+Tab then activates Vertex with the panel still key, so the first click
  // on the main window is spent making it key. Hand key back to the main window
  // on activation unless the pointer is currently over the island.
  const onActive = () => {
    setImmediate(() => {
      if (owner.isDestroyed()) return
      const panelKey = Boolean(panel && !panel.isDestroyed() && panel.isFocused())
      writeLog("window", `activity-island app active panelKey=${panelKey} ${describe()}`)
      if (!panelKey || !ignoring || !owner.isVisible() || owner.isMinimized()) return
      owner.focus()
      writeLog("window", `activity-island app active handed key to main ${describe()}`)
    })
  }
  app.on("did-become-active", onActive)
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) panel?.destroy()
  })
  contents.on("render-process-gone", () => panel?.destroy())
  owner.once("closed", () => {
    app.off("did-become-active", onActive)
    panel?.destroy()
  })
}
