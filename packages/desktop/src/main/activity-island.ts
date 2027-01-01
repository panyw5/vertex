import { app, BrowserWindow, screen } from "electron"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  ISLAND_SHRINK_DELAY_MS,
  ISLAND_STAGE_WIDTH,
  type IslandAction,
  type IslandActionResult,
  type IslandPhase,
  type IslandSnapshot,
  type IslandSurfaceState,
  type IslandWindowState,
} from "@opencode-ai/app/activity-island/protocol"
import { trustedActivityIslandWindow, trustedRendererWindow } from "./ipc-trust"
import { write as writeLog } from "./logging"

const root = dirname(fileURLToPath(import.meta.url))
const islands = new WeakSet<BrowserWindow>()

export function isActivityIsland(win: BrowserWindow) {
  return islands.has(win)
}

/**
 * Single main-process authority for the macOS Activity Island NSPanel.
 *
 * Architectural guarantees:
 * - Runs in an isolated BrowserWindow (`activity-island.html`) with a least-privilege preload;
 *   crashes or SolidJS reactive faults in the island can never affect the main renderer.
 * - Created lazily and kept persistently hidden when idle (`showInactive` / `hide`), never
 *   destroyed and recreated on transient session count drops.
 * - Owns canonical window geometry, visibility, focus handoff, and mouse passthrough state,
 *   broadcasting authoritative `IslandWindowState` snapshots back to the island renderer.
 */
export function wireActivityIsland(owner: BrowserWindow, loadWindow: (win: BrowserWindow, html: string) => void) {
  if (process.platform !== "darwin") return

  let panel: BrowserWindow | undefined
  let panelReady = false
  let latestSnapshot: IslandSnapshot | null = null
  let visible = false
  let ignoring = true
  let focusable = false
  let pendingMainFocus = false
  let phase: IslandPhase = "hidden"
  let size = { width: ISLAND_STAGE_WIDTH, height: 32 }
  let surfaceRevision = 0
  let windowRevision = 0
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  let focusRetryTimers: ReturnType<typeof setTimeout>[] = []

  const contents = owner.webContents

  const computeMetrics = () => {
    const display = screen.getPrimaryDisplay()
    const { bounds, workArea } = display
    const availTop = Math.max(0, workArea.y - bounds.y)
    const bandHeight = Math.max(24, availTop || 32)
    const hasNotch = bandHeight >= 32
    const maxBodyHeight = Math.max(200, Math.min(540, workArea.height - 130))
    return { bounds, bandHeight, hasNotch, maxBodyHeight }
  }

  const describe = () => {
    const main = owner.isDestroyed()
      ? "main=destroyed"
      : `mainFocused=${owner.isFocused()} mainVisible=${owner.isVisible()} mainMinimized=${owner.isMinimized()}`
    if (!panel || panel.isDestroyed()) return `${main} panel=none`
    const b = panel.getBounds()
    return `${main} phase=${phase} panelFocused=${panel.isFocused()} panelVisible=${panel.isVisible()} panelIgnore=${ignoring} panel=(${b.x},${b.y},${b.width},${b.height})`
  }

  const buildWindowState = (): IslandWindowState => {
    const { bandHeight, hasNotch, maxBodyHeight } = computeMetrics()
    return {
      revision: ++windowRevision,
      visible,
      mainFocused: !owner.isDestroyed() && owner.isFocused(),
      panelFocused: Boolean(panel && !panel.isDestroyed() && panel.isFocused()),
      ignoringMouse: ignoring,
      bandHeight,
      hasNotch,
      maxBodyHeight,
    }
  }

  const broadcastWindowState = (reason: string) => {
    if (!panel || panel.isDestroyed() || !panelReady) return
    const state = buildWindowState()
    writeLog(
      "window",
      `activity-island window-state rev=${state.revision} reason=${reason} visible=${state.visible} mainFocused=${state.mainFocused} panelFocused=${state.panelFocused} ignore=${state.ignoringMouse}`,
    )
    panel.webContents.send("activity-island:window-state", state)
  }

  const clearShrinkTimer = () => {
    if (!shrinkTimer) return
    clearTimeout(shrinkTimer)
    shrinkTimer = undefined
  }

  const clearFocusRetryTimers = () => {
    if (focusRetryTimers.length === 0) return
    for (const timer of focusRetryTimers) clearTimeout(timer)
    focusRetryTimers = []
  }

  const syncFocusable = (nextFocusable: boolean, reason: string) => {
    if (!panel || panel.isDestroyed()) return
    if (focusable === nextFocusable) return
    focusable = nextFocusable
    panel.setFocusable(focusable)
    writeLog("window", `activity-island focusable=${focusable} reason=${reason} ${describe()}`)
  }

  const setIgnore = (nextIgnore: boolean, reason: string) => {
    if (!panel || panel.isDestroyed()) return
    if (ignoring === nextIgnore) return
    ignoring = nextIgnore
    panel.setIgnoreMouseEvents(ignoring, ignoring ? { forward: true } : undefined)
    writeLog("window", `activity-island ignore-mouse ignore=${ignoring} reason=${reason} ${describe()}`)
    broadcastWindowState(`ignore-${reason}`)
  }

  const place = (targetWidth: number, targetHeight: number, show: boolean) => {
    if (!panel || panel.isDestroyed()) return
    const { bounds } = computeMetrics()
    const clampedW = Math.max(1, Math.min(680, Math.ceil(targetWidth)))
    const clampedH = Math.max(1, Math.min(860, Math.ceil(targetHeight)))
    const rawWidth = Math.min(clampedW, bounds.width)
    // Keep even width so center alignment never jitters by 1px during morph transitions.
    const width = Math.min(bounds.width, Math.ceil(rawWidth / 2) * 2)
    const height = Math.min(clampedH, bounds.height)
    const x = bounds.x + Math.round((bounds.width - width) / 2)
    const changed = size.width !== width || size.height !== height || !panel.isVisible()
    size = { width, height }
    if (changed) {
      panel.setBounds({ x, y: bounds.y, width, height }, false)
      writeLog(
        "window",
        `activity-island placed target=(${x},${bounds.y},${width},${height}) show=${show}`,
      )
    }
    if (show && !panel.isVisible()) {
      panel.showInactive()
      visible = true
      broadcastWindowState("show")
    }
  }

  const hidePanel = (reason: string) => {
    clearShrinkTimer()
    phase = "hidden"
    if (!panel || panel.isDestroyed()) {
      visible = false
      focusable = false
      return
    }
    syncFocusable(false, `hide-${reason}`)
    if (ignoring !== true) {
      ignoring = true
      panel.setIgnoreMouseEvents(true, { forward: true })
    }
    panel.blur()
    if (panel.isVisible() || visible) {
      panel.hide()
      visible = false
      writeLog("window", `activity-island hidden reason=${reason} ${describe()}`)
      broadcastWindowState(`hide-${reason}`)
    }
  }

  const handFocusToMain = (reason: string, stealApp: boolean) => {
    if (owner.isDestroyed()) return
    if (panel && !panel.isDestroyed()) {
      syncFocusable(false, reason)
      if (ignoring !== true) {
        ignoring = true
        panel.setIgnoreMouseEvents(true, { forward: true })
      }
      // Always blur unconditionally: when the app was inactive, panel.isFocused()
      // can still read false while macOS WindowServer holds key status on NSPanel.
      panel.blur()
    }
    if (owner.isMinimized()) owner.restore()
    owner.moveTop()
    owner.show()
    if (stealApp) app.focus({ steal: true })
    owner.focus()
  }

  const showMain = (reason: string) => {
    if (owner.isDestroyed()) return
    pendingMainFocus = true
    clearFocusRetryTimers()
    writeLog("window", `activity-island show-main reason=${reason} before ${describe()}`)
    handFocusToMain(`show-main-${reason}`, true)
    broadcastWindowState(`show-main-${reason}`)
    writeLog("window", `activity-island show-main reason=${reason} after ${describe()}`)
    // macOS activates apps asynchronously across WindowServer; re-assert key focus on owner
    // if the first synchronous focus() landed before activation settled.
    for (const delay of [50, 180]) {
      focusRetryTimers.push(
        setTimeout(() => {
          if (owner.isDestroyed() || !pendingMainFocus) return
          if (owner.isFocused()) {
            pendingMainFocus = false
            clearFocusRetryTimers()
            return
          }
          if (!owner.isVisible() || owner.isMinimized()) return
          writeLog("window", `activity-island show-main retry delay=${delay}ms ${describe()}`)
          handFocusToMain(`show-main-retry-${delay}`, true)
          broadcastWindowState(`show-main-retry-${delay}`)
        }, delay),
      )
    }
  }

  const applySurface = (surface: IslandSurfaceState) => {
    if (!panel || panel.isDestroyed()) return
    if (surface.revision < surfaceRevision) {
      writeLog("window", `activity-island surface ignored stale rev=${surface.revision} current=${surfaceRevision}`)
      return
    }
    surfaceRevision = surface.revision
    phase = surface.phase

    if (surface.phase === "hidden") {
      hidePanel("surface-hidden")
      return
    }

    // Only allow the NSPanel to become key window while expanded (for text input / Escape).
    // Keeping it non-focusable when collapsed or collapsing prevents macOS from stealing key
    // focus from the main window on Cmd+Tab, Dock click, or showMain().
    syncFocusable(surface.phase === "expanded" && !pendingMainFocus, `surface-${surface.phase}`)
    const nextIgnore = surface.phase === "collapsing" ? true : !surface.pointerHit
    setIgnore(nextIgnore, `surface-${surface.phase}`)

    const targetW = Math.max(1, Math.min(680, Math.ceil(surface.width)))
    const targetH = Math.max(1, Math.min(860, Math.ceil(surface.height)))
    const needsGrow = targetW > size.width || targetH > size.height
    const needsShrink = targetW < size.width || targetH < size.height

    clearShrinkTimer()

    if (surface.allowImmediateShrink || !visible) {
      place(targetW, targetH, true)
      return
    }

    if (needsGrow) {
      place(Math.max(size.width, targetW), Math.max(size.height, targetH), true)
      if (needsShrink) {
        shrinkTimer = setTimeout(() => {
          shrinkTimer = undefined
          if (phase !== "hidden") place(targetW, targetH, true)
        }, ISLAND_SHRINK_DELAY_MS)
      }
      return
    }

    if (needsShrink) {
      shrinkTimer = setTimeout(() => {
        shrinkTimer = undefined
        if (phase !== "hidden") place(targetW, targetH, true)
      }, ISLAND_SHRINK_DELAY_MS)
    } else if (!panel.isVisible()) {
      place(targetW, targetH, true)
    }
  }

  const onDisplayChange = () => {
    if (!panel || panel.isDestroyed()) return
    const { bandHeight } = computeMetrics()
    if (phase === "collapsed") {
      place(size.width, bandHeight, visible)
    } else if (visible) {
      place(size.width, size.height, true)
    }
    broadcastWindowState("display-change")
  }

  const ensurePanel = () => {
    if (panel && !panel.isDestroyed()) return panel
    const { bandHeight } = computeMetrics()
    size = { width: ISLAND_STAGE_WIDTH, height: bandHeight }
    panelReady = false
    visible = false
    ignoring = true
    focusable = false
    surfaceRevision = 0

    const win = new BrowserWindow({
      type: "panel",
      show: false,
      focusable: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      movable: false,
      resizable: false,
      fullscreenable: false,
      minimizable: false,
      maximizable: false,
      enableLargerThanScreen: true,
      width: size.width,
      height: size.height,
      webPreferences: {
        preload: join(root, "../preload/activity-island.js"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })

    panel = win
    islands.add(win)

    // Exclude the overlay panel from the macOS Dock window list and Window menu so it never
    // appears as a second selectable app window or competes with the main window for activation.
    win.excludedFromShownWindowsMenu = true
    win.setHiddenInMissionControl(true)

    win.webContents.on("will-navigate", (event) => event.preventDefault())
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    // "screen-saver" level sits above the macOS menu bar / notch so the island sits at y=0 without protruding below.
    win.setAlwaysOnTop(true, "screen-saver")
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setIgnoreMouseEvents(true, { forward: true })

    win.on("focus", () => {
      writeLog("window", `activity-island panel focus ${describe()}`)
      broadcastWindowState("panel-focus")
    })
    win.on("blur", () => {
      writeLog("window", `activity-island panel blur ${describe()}`)
      broadcastWindowState("panel-blur")
    })

    // Per-WebContents IPC handlers scoped strictly to this standalone island window.
    win.webContents.ipc.handle("activity-island:panel-init", (event) => {
      if (trustedActivityIslandWindow(event) !== win) return null
      panelReady = true
      const state = buildWindowState()
      writeLog(
        "window",
        `activity-island panel-init rev=${state.revision} hasSnapshot=${Boolean(latestSnapshot)} sessions=${latestSnapshot?.sessions.length ?? 0}`,
      )
      return { snapshot: latestSnapshot, windowState: state }
    })

    win.webContents.ipc.handle("activity-island:surface", (event, surface: IslandSurfaceState) => {
      if (trustedActivityIslandWindow(event) !== win) return
      if (!surface || !Number.isFinite(surface.width) || !Number.isFinite(surface.height)) return
      applySurface(surface)
    })

    win.webContents.ipc.handle("activity-island:panel-action", (event, action: IslandAction) => {
      if (trustedActivityIslandWindow(event) !== win) return
      writeLog("window", `activity-island action type=${action.type} id=${action.actionId}`)
      if (action.type === "app.open-main") {
        showMain("app.open-main")
        if (!win.isDestroyed()) {
          const result: IslandActionResult = { actionId: action.actionId, ok: true }
          win.webContents.send("activity-island:action-result", result)
        }
        return
      }
      if (action.type === "session.open") {
        showMain("session.open")
      }
      if (!owner.isDestroyed()) {
        owner.webContents.send("activity-island:dispatch-action", action)
      }
    })

    win.webContents.ipc.on(
      "activity-island:panel-log",
      (event, level: "debug" | "info" | "warn" | "error", message: string) => {
        if (trustedActivityIslandWindow(event) !== win) return
        const mapped = level === "debug" ? "info" : level
        writeLog("renderer", `[activity-island:panel] ${message}`, undefined, mapped)
      },
    )

    win.webContents.on("render-process-gone", (_event, details) => {
      writeLog("window", `activity-island render-process-gone reason=${details.reason} exitCode=${details.exitCode}`, undefined, "error")
      clearShrinkTimer()
      panelReady = false
      visible = false
      if (!win.isDestroyed()) win.destroy()
      if (panel === win) panel = undefined
    })

    win.once("closed", () => {
      clearShrinkTimer()
      if (panel === win) {
        panel = undefined
        panelReady = false
        visible = false
        phase = "hidden"
      }
      writeLog("window", "activity-island closed")
    })

    writeLog("window", "activity-island created (standalone)")
    loadWindow(win, "activity-island.html")
    return win
  }

  // Main renderer -> Main process bridge handlers.
  contents.ipc.handle("activity-island:push-snapshot", (event, snapshot: IslandSnapshot) => {
    if (trustedRendererWindow(event) !== owner) return
    latestSnapshot = snapshot
    const active = Boolean(snapshot.enabled && snapshot.sessions.length > 0)
    if (active) {
      const win = ensurePanel()
      if (panelReady && !win.isDestroyed()) {
        win.webContents.send("activity-island:snapshot", snapshot)
      }
      return
    }
    if (panel && !panel.isDestroyed()) {
      if (panelReady) panel.webContents.send("activity-island:snapshot", snapshot)
      if (phase === "hidden" || phase === "collapsed") hidePanel("snapshot-empty")
    }
  })

  contents.ipc.handle("activity-island:action-result", (event, result: IslandActionResult) => {
    if (trustedRendererWindow(event) !== owner) return
    if (!panel || panel.isDestroyed() || !panelReady) return
    panel.webContents.send("activity-island:action-result", result)
  })

  const onOwnerFocus = () => {
    pendingMainFocus = false
    clearFocusRetryTimers()
    broadcastWindowState("main-focus")
  }
  const onOwnerBlur = () => broadcastWindowState("main-blur")

  // Ensure activating Vertex (Cmd+Tab, Dock icon click, or clicking a session in the island)
  // always lands key focus on the main window whenever the island is not actively capturing
  // pointer input in an expanded card.
  const ensureMainFocusOnActivation = (trigger: "did-become-active" | "activate") => {
    setImmediate(() => {
      if (owner.isDestroyed()) return
      const panelKey = Boolean(panel && !panel.isDestroyed() && panel.isFocused())
      const mainFocused = owner.isFocused()
      writeLog("window", `activity-island app ${trigger} panelKey=${panelKey} pendingMainFocus=${pendingMainFocus} ${describe()}`)
      if (
        !mainFocused &&
        owner.isVisible() &&
        !owner.isMinimized() &&
        (pendingMainFocus || ignoring || phase !== "expanded")
      ) {
        handFocusToMain(`app-${trigger}`, false)
        writeLog("window", `activity-island app ${trigger} handed focus to main ${describe()}`)
      }
      broadcastWindowState(`app-${trigger}`)
    })
  }
  const onActive = () => ensureMainFocusOnActivation("did-become-active")
  const onActivate = () => ensureMainFocusOnActivation("activate")

  owner.on("focus", onOwnerFocus)
  owner.on("blur", onOwnerBlur)
  app.on("did-become-active", onActive)
  app.on("activate", onActivate)
  screen.on("display-metrics-changed", onDisplayChange)
  screen.on("display-removed", onDisplayChange)
  screen.on("display-added", onDisplayChange)

  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      latestSnapshot = null
      hidePanel("main-navigation")
    }
  })
  contents.on("render-process-gone", () => {
    latestSnapshot = null
    hidePanel("main-render-gone")
  })
  owner.once("closed", () => {
    clearShrinkTimer()
    clearFocusRetryTimers()
    owner.off("focus", onOwnerFocus)
    owner.off("blur", onOwnerBlur)
    app.off("did-become-active", onActive)
    app.off("activate", onActivate)
    screen.off("display-metrics-changed", onDisplayChange)
    screen.off("display-removed", onDisplayChange)
    screen.off("display-added", onDisplayChange)
    if (panel && !panel.isDestroyed()) panel.destroy()
  })
}
