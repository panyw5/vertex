import { getFilename } from "@opencode-ai/core/util/path"
import { Mark } from "@opencode-ai/ui/logo"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { delegateEvents } from "solid-js/web"
import { PopupPortal } from "./popup-portal"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync-context"
import { useLanguage } from "@/context/language"
import { usePermission } from "@/context/permission"
import { usePlatform, type Platform } from "@/context/platform"
import { useServer } from "@/context/server"
import { useSessionTabs } from "@/context/session-tabs"
import { domainFromDirectory, mainDomain } from "@/pages/layout/extra-agents"
import { authTokenFromCredentials } from "@/utils/server"
import styles from "./island.css?inline"
import { IslandNoteView, IslandRequestCard, type IslandNote, type IslandQuestionDraft } from "./request-card"
import {
  activityRequests,
  activitySessions,
  HOVER_DWELL_MS,
  HOVER_LEAVE_GRACE_MS,
  HOVER_RETRY_MS,
  NOTE_DURATION_MS,
  orderRequestQueue,
  PointerVelocity,
  promoteRequestInQueue,
  REQUEST_HOLD_MS,
  sameActivitySessions,
  sameIslandRequestItem,
  sameIslandRequests,
  type ActivitySession,
} from "./sessions"

type Opener = "hover" | "click" | "request"
type ViewMode = "request" | "sessions"

const OPEN_WIDTH = 468
const OPEN_MARGIN_X = 32
const STAGE_WIDTH = OPEN_WIDTH + OPEN_MARGIN_X * 2
const OPEN_MARGIN_BOTTOM = 40
const NOTCH_CUTOUT_WIDTH = 200
const SHRINK_DELAY_MS = 340

export function ActivityIsland() {
  const platform = usePlatform()
  const host = platform.activityIsland!
  const server = useServer()
  const permission = usePermission()
  const sync = useGlobalSync()
  const { interactions } = sync
  const sdk = useGlobalSDK()
  const loading = new Set<string>()

  function load(name: string) {
    if (sync.loaded(name) || loading.has(name)) return
    loading.add(name)
    console.debug("[activity-island] loading background sessions")
    void sync.project
      .loadSessions(name, { silent: true })
      .then(() => {
        if (sync.loaded(name)) return sync.session.status.refresh(name, "manual")
      })
      .catch((error) => console.warn(`[activity-island] background sync failed error=${String(error)}`))
      .finally(() => loading.delete(name))
  }

  // A background session may start before its project has a sidebar store.
  onCleanup(
    sdk.listenAll(({ name, details, domain }) => {
      if (
        details.type !== "permission.asked" &&
        details.type !== "question.asked" &&
        !(details.type === "session.status" && details.properties.status.type !== "idle")
      )
        return
      if (name && domain === domainFromDirectory(name)) load(name)
    }),
  )

  // Recover sessions that started before the island was enabled or reloaded.
  createEffect(() => {
    const connection = server.currentFor(mainDomain)
    if (connection?.type !== "sidecar") return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const { url, username, password } = connection.http
    const headers = new Headers()
    if (password) headers.set("Authorization", "Basic " + authTokenFromCredentials({ username, password }))
    void (platform.fetch ?? fetch)(
      new Request(new URL("/global/activity", url), {
        headers,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      }),
    )
      .then(async (response) => {
        if (!response.ok) return
        const activity = await response.json()
        if (controller.signal.aborted || !Array.isArray(activity?.items)) return
        for (const item of activity.items) {
          if (item?.kind !== "session" || typeof item.directory !== "string" || !item.directory) continue
          if (domainFromDirectory(item.directory) === mainDomain) load(item.directory)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.warn(`[activity-island] activity lookup failed error=${String(error)}`)
      })
  })

  const sessions = createMemo(
    () => {
      const sources = interactions.loaded().flatMap((directory) => {
        const scope = interactions.identity(directory)
        const state = interactions.pending(directory)
        return scope && state ? [{ scope, directory, state }] : []
      })
      return activitySessions(sources, permission.autoResponds)
    },
    undefined,
    { equals: sameActivitySessions },
  )

  return (
    <Show when={permission.ready() && sessions().length > 0}>
      <IslandPanel host={host} sessions={sessions()} />
    </Show>
  )
}

function IslandPanel(props: { host: NonNullable<Platform["activityIsland"]>; sessions: ActivitySession[] }) {
  const [popup, setPopup] = createSignal<Window>()
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const scheduleOpen = (retry: boolean, delay: number) => {
    if (disposed) return
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      open(retry)
    }, delay)
  }

  // A previous panel may still be closing when the next session starts.
  const open = (retry: boolean) => {
    if (disposed) return
    const win = props.host.open()
    if (win) {
      console.debug("[activity-island] panel opened")
      // Only reopen if the native window actually closed; about:blank initial navigation fires unload while still open.
      const onUnexpectedClose = () => {
        setTimeout(() => {
          if (disposed || popup() !== win || !win.closed) return
          console.warn("[activity-island] panel closed unexpectedly, reopening")
          setPopup(undefined)
          scheduleOpen(true, 150)
        }, 50)
      }
      win.addEventListener("unload", onUnexpectedClose)
      setPopup(win)
      return
    }
    if (!retry) return console.warn("[activity-island] panel unavailable")
    scheduleOpen(false, 150)
  }

  open(true)
  onCleanup(() => {
    disposed = true
    if (retryTimer) clearTimeout(retryTimer)
    const win = popup()
    if (win && !win.closed) {
      console.debug("[activity-island] panel cleanup scheduling close")
      queueMicrotask(() => {
        if (win.closed) return
        try {
          win.close()
        } catch (error) {
          console.warn(`[activity-island] panel close failed error=${String(error)}`)
        }
      })
    }
  })
  return (
    <Show when={popup()} keyed>
      {(win) => <IslandContent popup={win} host={props.host} sessions={props.sessions} />}
    </Show>
  )
}

function IslandContent(props: {
  popup: Window
  host: NonNullable<Platform["activityIsland"]>
  sessions: ActivitySession[]
}) {
  const language = useLanguage()
  const tabs = useSessionTabs()
  const popup = props.popup
  if (popup.closed) {
    console.debug("[activity-island] content mount skipped reason=popup-closed")
    return null
  }
  const doc = popup.document
  doc.title = "Vertex"
  const style = doc.createElement("style")
  style.textContent = styles
  doc.head.append(style)

  const readAvailTop = () => {
    if (popup.closed) return 0
    return (popup.screen as Screen & { availTop?: number }).availTop ?? 0
  }
  const [bandHeight, setBandHeight] = createSignal(Math.max(24, readAvailTop() || 32))
  const hasNotch = createMemo(() => bandHeight() >= 32)

  const fitRoom = () => {
    if (popup.closed) return
    const topBand = Math.max(24, readAvailTop() || 32)
    setBandHeight(topBand)
    const maxBody = Math.max(200, Math.min(540, popup.screen.availHeight - 130))
    doc.documentElement.style.setProperty("--room", `${maxBody}px`)
    doc.documentElement.style.setProperty("--band-h", `${topBand}px`)
    doc.documentElement.style.setProperty("--notch-w", `${topBand >= 32 ? NOTCH_CUTOUT_WIDTH : 0}px`)
  }
  fitRoom()
  popup.addEventListener("resize", fitRoom)
  delegateEvents(["click", "input", "change", "keydown", "keyup", "pointerdown", "pointerup"], doc)

  const [state, setState] = createStore<{
    expanded: boolean
    opener: Opener
    view: ViewMode
    holding: boolean
    note: IslandNote | null
  }>({
    expanded: false,
    opener: "hover",
    view: "request",
    holding: false,
    note: null,
  })

  const [now, setNow] = createSignal(Date.now())
  // Keeps drawer mounted through the 300ms collapse morph so height animates smoothly from 1fr to 0fr.
  const [drawerMounted, setDrawerMounted] = createSignal(false)
  const sessionMap = createMemo(() => new Map(props.sessions.map((session) => [session.key, session])))
  const sessionKeys = createMemo(
    () => props.sessions.map((session) => session.key),
    undefined,
    { equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) },
  )
  // Maintain FIFO request order so newly arriving permissions/questions queue behind the active card.
  let requestQueueOrder: string[] = []
  const [queueTick, setQueueTick] = createSignal(0)
  const requests = createMemo(
    () => {
      queueTick()
      const ordered = orderRequestQueue(requestQueueOrder, activityRequests(props.sessions))
      requestQueueOrder = ordered.map((item) => item.key)
      return ordered
    },
    undefined,
    { equals: sameIslandRequests },
  )
  const currentRequest = createMemo(() => requests()[0], undefined, { equals: sameIslandRequestItem })
  const currentRequestKey = createMemo(() => currentRequest()?.key)
  const runningCount = createMemo(() => props.sessions.filter((s) => !s.requestID).length)
  const pendingCount = createMemo(() => requests().length)
  const showRequestFocus = createMemo(() => Boolean(state.note || (currentRequest() && state.view === "request")))

  // Timestamps when each request was first observed by the island (for live wait timer).
  const requestSeenAt = new Map<string, number>()
  const questionDraftMap = new Map<string, IslandQuestionDraft>()
  const knownRequests = new Set<string>()
  let lastLeadRequestKey: string | undefined
  let prevPendingCount = 0
  let foldedByUser = false
  let suppressHoverUntil = 0
  let digitHandler: ((digit: number) => boolean) | undefined

  let islandEl: HTMLElement | undefined
  let drawerInnerEl: HTMLElement | undefined
  let pointerInside = false
  let mainFocused = document.hasFocus()
  let mouseIgnored = true
  const velocity = new PointerVelocity()
  let hoverTimer: ReturnType<typeof setTimeout> | undefined
  let leaveTimer: ReturnType<typeof setTimeout> | undefined
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let noteTimer: ReturnType<typeof setTimeout> | undefined
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined
  let unmountDrawerTimer: ReturnType<typeof setTimeout> | undefined
  let expandRaf: number | undefined
  let tickTimer: ReturnType<typeof setInterval> | undefined

  const setMouseIgnored = (ignore: boolean, reason: string) => {
    if (mouseIgnored === ignore) return
    mouseIgnored = ignore
    console.debug(
      `[activity-island] mouse ignore=${ignore} reason=${reason} expanded=${state.expanded} pointerInside=${pointerInside} panel=${panelSize.width}x${panelSize.height}`,
    )
    void props.host.setIgnoreMouseEvents?.(ignore)
  }

  // Drop mouse capture; the next forwarded mousemove over the capsule re-enters.
  const releaseCapture = (reason: string) => {
    if (!pointerInside && mouseIgnored) return
    console.debug(`[activity-island] release capture reason=${reason} pointerInside=${pointerInside} ignored=${mouseIgnored}`)
    pointerInside = false
    velocity.reset()
    setMouseIgnored(true, reason)
  }

  // Keep window width constant (STAGE_WIDTH) so x/width never change and Chromium never flashes horizontally.
  let panelSize = { width: 0, height: 0 }

  const sendResize = (width: number, height: number) => {
    if (popup.closed) return
    const nextW = Math.ceil(width)
    const nextH = Math.ceil(height)
    if (!nextW || !nextH) return
    if (panelSize.width === nextW && panelSize.height === nextH) return
    panelSize = { width: nextW, height: nextH }
    console.debug(`[activity-island] panel resize width=${nextW} height=${nextH} expanded=${state.expanded}`)
    void props.host
      .resize(nextW, nextH)
      .catch((error) => {
        panelSize = { width: 0, height: 0 }
        console.warn(`[activity-island] resize failed error=${String(error)}`)
      })
  }

  const computeTargetWindowSize = (expanded: boolean) => {
    if (expanded) {
      // Measure full settled drawer height (scrollHeight) instead of intermediate 60fps animation frames,
      // so the native NSPanel resizes once instead of 20 times during the 300ms morph.
      const drawerHeight = drawerInnerEl?.scrollHeight ?? 0
      const islandHeight =
        drawerHeight > 0 ? bandHeight() + drawerHeight : Math.max(120, islandEl?.getBoundingClientRect().height ?? 240)
      return { width: STAGE_WIDTH, height: Math.max(120, islandHeight) + OPEN_MARGIN_BOTTOM }
    }
    // Collapsed height sits strictly flush with the notch / menu bar band (zero protrusion onto content).
    return { width: STAGE_WIDTH, height: bandHeight() }
  }

  const syncWindowBounds = (expanded: boolean, allowImmediateShrink = false) => {
    if (popup.closed) return
    const target = computeTargetWindowSize(expanded)
    const needsGrow = target.width > panelSize.width || target.height > panelSize.height
    const needsShrink = target.width < panelSize.width || target.height < panelSize.height

    if (shrinkTimer) {
      clearTimeout(shrinkTimer)
      shrinkTimer = undefined
    }

    if (allowImmediateShrink || panelSize.width === 0) {
      sendResize(target.width, target.height)
      // A forwarded mousemove during the collapse morph can re-capture the mouse;
      // once the panel shrinks out from under the cursor no leave event arrives.
      if (!expanded) releaseCapture("collapsed-resize")
      return
    }

    if (needsGrow) {
      // Expand immediately to envelope both current and target so morphing never clips.
      sendResize(Math.max(panelSize.width, target.width), Math.max(panelSize.height, target.height))
      if (needsShrink) {
        shrinkTimer = setTimeout(() => {
          shrinkTimer = undefined
          syncWindowBounds(state.expanded, true)
        }, SHRINK_DELAY_MS)
      }
      return
    }

    if (needsShrink) {
      // Defer shrinking until CSS morph animation settles.
      shrinkTimer = setTimeout(() => {
        shrinkTimer = undefined
        syncWindowBounds(state.expanded, true)
      }, SHRINK_DELAY_MS)
    }
  }

  const startTick = () => {
    if (tickTimer) return
    setNow(Date.now())
    tickTimer = setInterval(() => setNow(Date.now()), 1000)
  }

  const stopTick = () => {
    if (!tickTimer) return
    clearInterval(tickTimer)
    tickTimer = undefined
  }

  // Only tick the 1s timer while a request card is visible (for live wait duration).
  createEffect(() => {
    if (state.expanded && showRequestFocus() && !state.note) startTick()
    else stopTick()
  })

  const expand = (opener: Opener, view?: ViewMode) => {
    if (opener === "click" || opener === "hover") {
      foldedByUser = false
    }
    if (leaveTimer) {
      clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
    if (hoverTimer) {
      clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    if (unmountDrawerTimer) {
      clearTimeout(unmountDrawerTimer)
      unmountDrawerTimer = undefined
    }
    const targetView = view ?? (requests().length > 0 || state.note ? "request" : "sessions")
    if (state.expanded) {
      if (opener === "click" || (opener === "request" && state.opener === "hover")) {
        setState("opener", opener)
      }
      if (view) setState("view", view)
      return
    }
    const wasMounted = drawerMounted()
    setDrawerMounted(true)
    setState({ opener, view: targetView })
    const commitExpand = () => {
      expandRaf = undefined
      // Size the native panel once to the exact settled height before triggering the CSS morph.
      syncWindowBounds(true, false)
      setState("expanded", true)
      console.debug(
        `[activity-island] expanded opener=${opener} view=${targetView} sessions=${props.sessions.length} pending=${pendingCount()}`,
      )
    }
    if (wasMounted) {
      commitExpand()
    } else {
      // Let browser paint 0fr initial frame first so CSS grid-template-rows transitions smoothly to 1fr.
      if (expandRaf != null) popup.cancelAnimationFrame(expandRaf)
      expandRaf = popup.requestAnimationFrame(() => {
        expandRaf = popup.requestAnimationFrame(commitExpand)
      })
    }
  }

  const collapse = (reason = "user") => {
    if (hoverTimer) {
      clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    if (leaveTimer) {
      clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
    if (expandRaf != null) {
      popup.cancelAnimationFrame(expandRaf)
      expandRaf = undefined
    }
    if (!state.expanded) {
      if (drawerMounted()) setDrawerMounted(false)
      return
    }
    const explicitFold =
      reason === "user-collapse" || reason === "escape" || reason === "header-click" || reason === "stage-click"
    if (explicitFold && pendingCount() > 0) {
      foldedByUser = true
    }
    // Reset pointer/mouse-capture state so transparent regions pass clicks immediately and hover does not bounce open.
    pointerInside = false
    velocity.reset()
    setMouseIgnored(true, `collapse-${reason}`)
    suppressHoverUntil = performance.now() + 450
    console.debug(`[activity-island] collapse reason=${reason} foldedByUser=${foldedByUser} pending=${pendingCount()}`)
    setState({ expanded: false, opener: "hover", holding: false })
    stopTick()
    if (unmountDrawerTimer) clearTimeout(unmountDrawerTimer)
    unmountDrawerTimer = setTimeout(() => {
      unmountDrawerTimer = undefined
      if (!state.expanded) {
        console.debug(`[activity-island] drawer unmounting pending=${pendingCount()} note=${Boolean(state.note)}`)
        setDrawerMounted(false)
      }
    }, SHRINK_DELAY_MS)
    syncWindowBounds(false, false)
  }

  const settleRequestIfDone = () => {
    if (!state.expanded || state.opener !== "request") return
    if (state.note || requests().length > 0) return
    if (pointerInside) {
      console.debug("[activity-island] requests cleared while pointer inside, switching opener to hover")
      setState("opener", "hover")
    } else {
      collapse("requests-cleared")
    }
  }

  const showNote = (note: IslandNote) => {
    if (noteTimer) clearTimeout(noteTimer)
    setState("note", note)
    noteTimer = setTimeout(() => {
      noteTimer = undefined
      setState("note", null)
      settleRequestIfDone()
    }, NOTE_DURATION_MS)
  }

  // Track request arrivals (auto-expand on new request, queue behind active) and lead switches (600ms anti-misclick hold).
  createEffect(() => {
    const list = requests()
    const currentKeys = new Set(list.map((r) => r.key))
    const ts = Date.now()
    const added: string[] = []

    for (const item of list) {
      if (!requestSeenAt.has(item.key)) requestSeenAt.set(item.key, ts)
      if (!knownRequests.has(item.key)) {
        knownRequests.add(item.key)
        added.push(item.key)
      }
    }
    for (const key of Array.from(requestSeenAt.keys())) {
      if (!currentKeys.has(key)) requestSeenAt.delete(key)
    }
    for (const key of Array.from(questionDraftMap.keys())) {
      if (!currentKeys.has(key)) questionDraftMap.delete(key)
    }

    if (list.length === 0) {
      foldedByUser = false
    }

    const lead = list[0]
    const hasNew = added.length > 0
    if (hasNew && lead) {
      if (state.expanded && state.view === "request") {
        console.debug(
          `[activity-island] queued new request behind active active=${lead.key} added=${added.join(",")} total=${list.length}`,
        )
      } else if (foldedByUser) {
        console.debug(
          `[activity-island] suppress auto-expand while folded by user added=${added.join(",")} total=${list.length}`,
        )
      } else if (mainFocused || document.hasFocus()) {
        console.debug(`[activity-island] suppress auto-expand while main window focused added=${added.join(",")}`)
      } else if (state.expanded && state.view === "sessions" && prevPendingCount > 0) {
        console.debug(
          `[activity-island] queued new request while viewing sessions added=${added.join(",")} total=${list.length}`,
        )
      } else {
        console.debug(`[activity-island] new request auto-expand key=${lead.key} kind=${lead.kind} total=${list.length}`)
        expand("request", "request")
      }
    }
    prevPendingCount = list.length

    if (lastLeadRequestKey && lead && lead.key !== lastLeadRequestKey && state.expanded && !state.note) {
      if (holdTimer) clearTimeout(holdTimer)
      setState("holding", true)
      console.debug(`[activity-island] lead request changed, holding for ${REQUEST_HOLD_MS}ms next=${lead.key}`)
      holdTimer = setTimeout(() => {
        holdTimer = undefined
        setState("holding", false)
      }, REQUEST_HOLD_MS)
    }
    lastLeadRequestKey = lead?.key

    if (!lead && state.view === "request" && !state.note) {
      setState("view", "sessions")
      settleRequestIfDone()
    }
  })

  const promoteSessionRequest = (sessionKey: string) => {
    const match = requests().find((item) => item.session.key === sessionKey)
    if (match && requestQueueOrder[0] !== match.key) {
      requestQueueOrder = promoteRequestInQueue(requestQueueOrder, match.key)
      console.debug(`[activity-island] promoted session request key=${match.key}`)
      setQueueTick((n) => n + 1)
    }
  }

  const openSession = (session: ActivitySession) => {
    console.debug(`[activity-island] activate session=${session.id}`)
    collapse("open-session")
    void props.host.showMain()
    void tabs.activate({ type: "session", directory: session.directory, id: session.id }).then((result) => {
      console.debug(`[activity-island] activation session=${session.id} result=${result}`)
    })
  }

  const openMainApp = () => {
    console.debug("[activity-island] open main app")
    collapse("open-main")
    void props.host.showMain()
  }

  const lockOpenerOnInteract = () => {
    if (state.expanded && state.opener === "hover") {
      setState("opener", "click")
    }
  }

  // Hover dwell + velocity intent (Kettu-style).
  const armHover = (delay: number) => {
    if (hoverTimer) clearTimeout(hoverTimer)
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined
      if (!pointerInside || state.expanded) return
      if (velocity.isSlowOrStill(performance.now())) {
        expand("hover")
      } else {
        armHover(HOVER_RETRY_MS)
      }
    }, delay)
  }

  const handleEnter = (x: number, y: number) => {
    pointerInside = true
    setMouseIgnored(false, "pointer-enter")
    const nowTs = performance.now()
    velocity.record(x, y, nowTs)
    if (leaveTimer) {
      clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
    if (!state.expanded) {
      const wait = Math.max(HOVER_DWELL_MS, Math.ceil(suppressHoverUntil - nowTs))
      armHover(wait)
    }
  }

  const handleLeave = () => {
    if (!pointerInside) return
    pointerInside = false
    setMouseIgnored(true, "pointer-leave")
    velocity.reset()
    if (hoverTimer) {
      clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    if (state.expanded && state.opener === "hover") {
      if (leaveTimer) clearTimeout(leaveTimer)
      leaveTimer = setTimeout(() => {
        leaveTimer = undefined
        if (!pointerInside && state.expanded && state.opener === "hover") {
          collapse("hover-leave")
        }
      }, HOVER_LEAVE_GRACE_MS)
    }
  }

  // Hit-test against the visible island rect on document mousemove so forwarded events work seamlessly
  // while transparent margins pass clicks straight through to windows underneath.
  const onDocMouseMove = (event: MouseEvent) => {
    const rect = islandEl?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return
    const inside =
      event.clientX >= rect.left - 2 &&
      event.clientX <= rect.right + 2 &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom + 2
    if (inside) {
      if (!pointerInside) handleEnter(event.clientX, event.clientY)
      else velocity.record(event.clientX, event.clientY, performance.now())
    } else if (pointerInside) {
      handleLeave()
    }
  }

  const onDocMouseLeave = () => {
    handleLeave()
  }

  const onBlur = () => {
    // Keep request-opened islands visible until answered; collapse click/hover ones on blur.
    if (state.expanded && state.opener !== "request") {
      collapse("blur")
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return
    if (event.key === "Escape") {
      collapse("escape")
      return
    }
    if (!state.expanded || !showRequestFocus() || state.note || state.holding) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const digit = Number(event.key)
    if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
      if (digitHandler?.(digit)) {
        event.preventDefault()
      }
    }
  }

  const onMainFocus = () => {
    mainFocused = true
    if (state.expanded && state.opener === "request" && !pointerInside) {
      collapse("main-focused")
    }
    if (!state.expanded) releaseCapture("main-focused")
  }

  const onMainBlur = () => {
    mainFocused = false
  }

  window.addEventListener("focus", onMainFocus)
  window.addEventListener("blur", onMainBlur)
  doc.addEventListener("mousemove", onDocMouseMove)
  doc.documentElement.addEventListener("mouseleave", onDocMouseLeave)
  popup.addEventListener("blur", onBlur)
  popup.addEventListener("keydown", onKeyDown)

  const observer = new doc.defaultView!.ResizeObserver(([entry]) => {
    if (!entry || popup.closed || !state.expanded) return
    syncWindowBounds(true, false)
  })

  onCleanup(() => {
    try {
      observer.disconnect()
    } catch (error) {
      console.warn(`[activity-island] observer disconnect failed error=${String(error)}`)
    }
    window.removeEventListener("focus", onMainFocus)
    window.removeEventListener("blur", onMainBlur)
    if (!popup.closed) {
      try {
        doc.removeEventListener("mousemove", onDocMouseMove)
        doc.documentElement.removeEventListener("mouseleave", onDocMouseLeave)
        popup.removeEventListener("resize", fitRoom)
        popup.removeEventListener("blur", onBlur)
        popup.removeEventListener("keydown", onKeyDown)
      } catch (error) {
        console.warn(`[activity-island] popup listener cleanup failed error=${String(error)}`)
      }
    }
    if (hoverTimer) clearTimeout(hoverTimer)
    if (leaveTimer) clearTimeout(leaveTimer)
    if (holdTimer) clearTimeout(holdTimer)
    if (noteTimer) clearTimeout(noteTimer)
    if (shrinkTimer) clearTimeout(shrinkTimer)
    if (unmountDrawerTimer) clearTimeout(unmountDrawerTimer)
    if (expandRaf != null) popup.cancelAnimationFrame(expandRaf)
    stopTick()
  })

  const statusLabel = (row: ActivitySession) => {
    if (row.permission) return language.t("home.recentSessions.status.permission")
    if (row.question) return language.t("home.recentSessions.status.question")
    return row.status === "retry" ? language.t("island.retry") : language.t("agentBackend.working")
  }

  const leadRequestKind = createMemo(() => currentRequest()?.kind)

  const bindIslandRef = (el: HTMLElement) => {
    islandEl = el
    queueMicrotask(() => {
      if (el.isConnected) {
        syncWindowBounds(state.expanded, true)
      }
    })
  }

  const bindDrawerInnerRef = (el: HTMLElement) => {
    drawerInnerEl = el
    queueMicrotask(() => {
      if (el.isConnected) {
        observer.observe(el)
      }
    })
  }

  return (
    <PopupPortal popup={popup} mount={doc.body}>
      <div
        class="island-stage"
        data-expanded={state.expanded}
        onClick={(event) => {
          if (event.target === event.currentTarget && state.expanded) collapse("stage-click")
        }}
      >
        <section
          class="island"
          data-expanded={state.expanded}
          data-notch={hasNotch()}
          data-attention={pendingCount() > 0}
          ref={bindIslandRef}
        >
          <Show
            when={state.expanded}
            fallback={
              <button
                type="button"
                class="capsule"
                aria-expanded="false"
                aria-label={language.t("island.active")}
                onClick={() => expand("click")}
              >
                <span class="wing wing-left">
                  <span class="brand-mark" aria-hidden="true">
                    <Mark class="brand-logo" />
                  </span>
                  <Show when={leadRequestKind() === "permission"}>
                    <span class="type-icon type-permission" aria-hidden="true">
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M8 1.8L13 4V7.6C13 10.9 10.9 13.4 8 14.4C5.1 13.4 3 10.9 3 7.6V4L8 1.8Z"
                          stroke="currentColor"
                          stroke-width="1.6"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </span>
                  </Show>
                  <Show when={leadRequestKind() === "question"}>
                    <span class="type-icon type-question" aria-hidden="true">
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                        <path
                          d="M6.2 6.1C6.2 5.1 7 4.3 8 4.3C9 4.3 9.8 5.1 9.8 6.1C9.8 7 9.1 7.4 8.4 7.9C8.1 8.1 8 8.4 8 8.9M8 11.4V11.6"
                          stroke="currentColor"
                          stroke-width="1.6"
                          stroke-linecap="round"
                        />
                        <circle cx="8" cy="8" r="6.2" stroke="currentColor" stroke-width="1.5" />
                      </svg>
                    </span>
                  </Show>
                </span>

                <Show when={hasNotch()}>
                  <span class="notch-spacer" aria-hidden="true" />
                </Show>

                <span class="wing wing-right">
                  <Show
                    when={pendingCount() > 0}
                    fallback={
                      <>
                        <span class="live-dot" aria-hidden="true" />
                        <span class="count-tile">{props.sessions.length}</span>
                      </>
                    }
                  >
                    <span class="warn-dot" aria-hidden="true" />
                    <span class="count-tile count-warn">{pendingCount()}</span>
                  </Show>
                </span>
              </button>
            }
          >
            <header class="panel-header">
              <button type="button" class="header-brand" onClick={() => collapse("header-click")}>
                <span class="brand-mark" aria-hidden="true">
                  <Mark class="brand-logo" />
                </span>
                <span class="brand-name">Vertex</span>
                <Show when={pendingCount() > 0} fallback={<span class="live-dot" aria-hidden="true" />}>
                  <span class="warn-dot" aria-hidden="true" />
                </Show>
              </button>

              <Show when={hasNotch()}>
                <span class="notch-spacer" aria-hidden="true" />
              </Show>

              <div class="header-pills">
                <Show when={pendingCount() > 0}>
                  <button
                    type="button"
                    class="hdr-pill hdr-amber"
                    data-active={state.view === "request"}
                    onClick={() => {
                      lockOpenerOnInteract()
                      setState("view", "request")
                    }}
                  >
                    <span class="pill-dot" aria-hidden="true" />
                    <span>
                      {language.t("island.pending")} {pendingCount()}
                    </span>
                  </button>
                </Show>
                <Show when={!hasNotch() && (runningCount() > 0 || (pendingCount() > 0 && state.view === "request"))}>
                  <button
                    type="button"
                    class="hdr-pill hdr-neutral"
                    data-active={state.view === "sessions"}
                    onClick={() => {
                      lockOpenerOnInteract()
                      setState("view", state.view === "sessions" && pendingCount() > 0 ? "request" : "sessions")
                    }}
                  >
                    <span>
                      {state.view === "request" && pendingCount() > 0
                        ? `${language.t("island.viewSessions")} ${props.sessions.length}`
                        : `${language.t("agentBackend.working")} ${runningCount()}`}
                    </span>
                  </button>
                </Show>
                <Show when={hasNotch() && pendingCount() === 0 && runningCount() > 0}>
                  <button
                    type="button"
                    class="hdr-pill hdr-neutral"
                    data-active={state.view === "sessions"}
                    onClick={() => {
                      lockOpenerOnInteract()
                      setState("view", "sessions")
                    }}
                  >
                    <span>
                      {language.t("agentBackend.working")} {runningCount()}
                    </span>
                  </button>
                </Show>
              </div>
            </header>
          </Show>

          <div class="island-drawer" aria-hidden={!state.expanded}>
            <div class="island-drawer-inner" ref={bindDrawerInnerRef}>
              <Show when={drawerMounted()}>
                <div class="panel-divider" />
                <div class="panel-body">
                  <Show
                    when={showRequestFocus()}
                    fallback={
                      <div class="session-list" data-compact={props.sessions.length > 4}>
                        <For each={sessionKeys()}>
                          {(key) => {
                            const initial = untrack(() => sessionMap().get(key))
                            if (!initial) return null
                            const item = () => sessionMap().get(key) ?? initial
                            return (
                              <button
                                type="button"
                                class="session-row"
                                data-waiting={Boolean(item().requestID)}
                                title={item().directory}
                                onClick={() => {
                                  const current = item()
                                  if (current.requestID) {
                                    lockOpenerOnInteract()
                                    promoteSessionRequest(current.key)
                                    setState("view", "request")
                                  } else {
                                    openSession(current)
                                  }
                                }}
                              >
                                <div class="row-top">
                                  <span class="row-title">{item().title}</span>
                                  <span class="project-pill">{getFilename(item().directory) || item().directory}</span>
                                  <span class="row-spacer" />
                                  <span class="row-open-hint">{language.t("island.open")} ↗</span>
                                  <span
                                    class="row-indicator"
                                    data-kind={item().requestID ? "waiting" : item().status === "retry" ? "retry" : "running"}
                                    aria-hidden="true"
                                  />
                                </div>
                                <Show when={props.sessions.length <= 4}>
                                  <div class="row-sub">
                                    <span
                                      class="row-status-text"
                                      data-kind={item().requestID ? "waiting" : item().status === "retry" ? "retry" : "running"}
                                    >
                                      {statusLabel(item())}
                                    </span>
                                  </div>
                                </Show>
                              </button>
                            )
                          }}
                        </For>

                        <div class="panel-footer">
                          <Show when={pendingCount() > 0}>
                            <button
                              type="button"
                              class="footer-btn footer-primary"
                              onClick={() => {
                                lockOpenerOnInteract()
                                setState("view", "request")
                              }}
                            >
                              {language.t("island.backToRequest")} ({pendingCount()})
                            </button>
                          </Show>
                          <span class="row-spacer" />
                          <button type="button" class="footer-btn" onClick={openMainApp}>
                            {language.t("island.openInApp")} ↗
                          </button>
                        </div>
                      </div>
                    }
                  >
                    <Show
                      when={state.note}
                      keyed
                      fallback={
                        <Show when={currentRequestKey()} keyed>
                          {(key) => {
                            const initial = untrack(currentRequest)
                            if (!initial) {
                              console.debug(`[activity-island] request card mount skipped key=${key} reason=missing-request`)
                              return null
                            }
                            const item = () => {
                              const current = currentRequest()
                              return current?.key === key ? current : initial
                            }
                            return (
                              <IslandRequestCard
                                item={item()}
                                moreCount={Math.max(0, pendingCount() - 1)}
                                holding={state.holding}
                                askedAt={requestSeenAt.get(key) ?? Date.now()}
                                now={now()}
                                draft={questionDraftMap.get(key)}
                                onDraftChange={(draft) => {
                                  if (
                                    Object.keys(draft.selected).length === 0 &&
                                    Object.keys(draft.custom).length === 0
                                  ) {
                                    questionDraftMap.delete(key)
                                  } else {
                                    questionDraftMap.set(key, draft)
                                  }
                                }}
                                onCollapse={() => collapse("user-collapse")}
                                onOpenSession={openSession}
                                onInteract={lockOpenerOnInteract}
                                onResult={showNote}
                                registerDigitAction={(fn) => {
                                  digitHandler = fn
                                }}
                              />
                            )
                          }}
                        </Show>
                      }
                    >
                      {(note) => <IslandNoteView note={note} />}
                    </Show>
                  </Show>
                </div>
              </Show>
            </div>
          </div>
        </section>
      </div>
    </PopupPortal>
  )
}
