import { Mark } from "@opencode-ai/ui/logo"
import { createEffect, createMemo, createSignal, ErrorBoundary, For, onCleanup, onMount, Show, untrack } from "solid-js"
import "./island.css"
import {
  ISLAND_NOTCH_CUTOUT_WIDTH,
  ISLAND_OPEN_MARGIN_BOTTOM,
  ISLAND_STAGE_WIDTH,
  type IslandAction,
  type IslandActionResult,
  type IslandLabels,
  type IslandPanelApi,
  type IslandPermissionView,
  type IslandQuestionView,
  type IslandSnapshot,
  type IslandWindowState,
} from "./protocol"
import { IslandNoteView, IslandRequestCard, type IslandQuestionDraft } from "./request-card"
import { HOVER_DWELL_MS, HOVER_LEAVE_GRACE_MS, HOVER_RETRY_MS, PointerVelocity } from "./sessions"
import {
  createInitialIslandFsmState,
  isDrawerMountedPhase,
  isExpandedVisualPhase,
  reduceIslandFsm,
  type IslandCollapseReason,
  type IslandFsmEffects,
  type IslandFsmEvent,
  type IslandFsmState,
} from "./state-machine"

type IslandActionInput = IslandAction extends infer T ? (T extends IslandAction ? Omit<T, "actionId"> : never) : never

const DEFAULT_LABELS: IslandLabels = {
  active: "Active sessions",
  pending: "Pending",
  working: "Working",
  viewSessions: "Sessions",
  open: "Open",
  openInApp: "Open in Vertex",
  backToRequest: "Back to request",
  collapse: "Collapse",
  questionTitle: "Question",
  customReply: "Write a custom reply...",
  dismiss: "Dismiss",
  submit: "Submit",
  deny: "Deny",
  allowOnce: "Allow once",
  allowAlways: "Allow always",
  moreWaitingTemplate: "+{{count}} waiting",
  waitedTemplate: "{{time}}",
  requestFailed: "Request failed",
}

const DEFAULT_WINDOW_STATE: IslandWindowState = {
  revision: 0,
  visible: false,
  mainFocused: true,
  panelFocused: false,
  ignoringMouse: true,
  bandHeight: 32,
  hasNotch: true,
  maxBodyHeight: 540,
}

export function StandaloneActivityIsland(props: { api: IslandPanelApi }) {
  return (
    <ErrorBoundary
      fallback={(error) => {
        props.api.log?.("error", `standalone boundary caught error=${String(error)}`)
        console.error("[activity-island] standalone boundary caught error", error)
        return null
      }}
    >
      <IslandRoot api={props.api} />
    </ErrorBoundary>
  )
}

function IslandRoot(props: { api: IslandPanelApi }) {
  const [snapshot, setSnapshot] = createSignal<IslandSnapshot | null>(null)
  const [windowState, setWindowState] = createSignal<IslandWindowState>(DEFAULT_WINDOW_STATE)
  const [fsm, setFsm] = createSignal<IslandFsmState>(createInitialIslandFsmState())
  const [now, setNow] = createSignal(Date.now())
  const [busyActionId, setBusyActionId] = createSignal<string | null>(null)
  const [actionError, setActionError] = createSignal("")

  const requestSeenAt = new Map<string, number>()
  const questionDraftMap = new Map<string, IslandQuestionDraft>()
  const pendingActions = new Map<string, { requestKey?: string; clearDraft?: boolean }>()
  const velocity = new PointerVelocity()

  let islandEl: HTMLElement | undefined
  let drawerInnerEl: HTMLElement | undefined
  let pointerInside = false
  let surfaceRevision = 0
  let actionSeq = 0
  let digitHandler: ((digit: number) => boolean) | undefined

  let phaseTimer: ReturnType<typeof setTimeout> | undefined
  let noteTimer: ReturnType<typeof setTimeout> | undefined
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let hoverTimer: ReturnType<typeof setTimeout> | undefined
  let leaveTimer: ReturnType<typeof setTimeout> | undefined
  let tickTimer: ReturnType<typeof setInterval> | undefined
  let expandRaf: number | undefined

  const log = (level: "debug" | "info" | "warn" | "error", message: string) => {
    props.api.log?.(level, message)
  }

  const sessions = createMemo(() => snapshot()?.sessions ?? [])
  const requests = createMemo(() => snapshot()?.requests ?? [])
  const labels = createMemo(() => snapshot()?.labels ?? DEFAULT_LABELS)
  const sessionMap = createMemo(() => new Map(sessions().map((session) => [session.key, session])))
  const sessionKeys = createMemo(() => sessions().map((session) => session.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]),
  })
  const currentRequest = createMemo(() => requests()[0])
  const currentRequestKey = createMemo(() => currentRequest()?.key)
  const pendingCount = createMemo(() => requests().length)
  const runningCount = createMemo(() => sessions().filter((s) => !s.requestID).length)
  const expanded = createMemo(() => isExpandedVisualPhase(fsm().phase))
  const drawerMounted = createMemo(() => isDrawerMountedPhase(fsm().phase))
  const holding = createMemo(() => fsm().holdingUntil > now())
  const showRequestFocus = createMemo(() => Boolean(fsm().note || (currentRequest() && fsm().view === "request")))

  const applyCssMetrics = (state: IslandWindowState) => {
    document.documentElement.style.setProperty("--room", `${state.maxBodyHeight}px`)
    document.documentElement.style.setProperty("--band-h", `${state.bandHeight}px`)
    document.documentElement.style.setProperty("--notch-w", `${state.hasNotch ? ISLAND_NOTCH_CUTOUT_WIDTH : 0}px`)
  }

  const clearPhaseTimers = () => {
    if (phaseTimer) {
      clearTimeout(phaseTimer)
      phaseTimer = undefined
    }
    if (expandRaf != null) {
      window.cancelAnimationFrame(expandRaf)
      expandRaf = undefined
    }
  }

  const clearHoverTimers = () => {
    if (hoverTimer) {
      clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    if (leaveTimer) {
      clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
  }

  const computeSurfaceHeight = (phase: IslandFsmState["phase"]) => {
    const ws = windowState()
    if (phase === "expanded" || phase === "expanding") {
      const drawerHeight = drawerInnerEl?.scrollHeight ?? 0
      const islandHeight =
        drawerHeight > 0 ? ws.bandHeight + drawerHeight : Math.max(120, islandEl?.getBoundingClientRect().height ?? 240)
      return Math.max(120, islandHeight) + ISLAND_OPEN_MARGIN_BOTTOM
    }
    return ws.bandHeight
  }

  const syncSurface = (allowImmediateShrink = false) => {
    const current = fsm()
    const height = computeSurfaceHeight(current.phase)
    const pointerHit = current.phase === "hidden" || current.phase === "collapsing" ? false : pointerInside
    void props.api
      .updateSurface({
        revision: ++surfaceRevision,
        phase: current.phase,
        width: ISLAND_STAGE_WIDTH,
        height,
        pointerHit,
        allowImmediateShrink,
      })
      .catch((error) => log("warn", `updateSurface failed error=${String(error)}`))
  }

  const runEffects = (effects: IslandFsmEffects) => {
    if (effects.log) log("debug", effects.log)
    if (effects.cancelPhaseTimer) clearPhaseTimers()
    if (effects.releasePointer) {
      clearHoverTimers()
      pointerInside = false
      velocity.reset()
    }
    if (effects.requestExpandCommit != null) {
      const id = effects.requestExpandCommit
      // Two frames allow initial 0fr paint before expanding to 1fr for smooth morphing.
      expandRaf = window.requestAnimationFrame(() => {
        expandRaf = window.requestAnimationFrame(() => {
          expandRaf = undefined
          dispatchFsm({ type: "EXPAND_COMMIT", transitionId: id })
        })
      })
    }
    if (effects.scheduleCollapseSettle) {
      const { transitionId, delayMs } = effects.scheduleCollapseSettle
      phaseTimer = setTimeout(() => {
        phaseTimer = undefined
        const snap = snapshot()
        dispatchFsm({
          type: "COLLAPSE_SETTLED",
          transitionId,
          enabled: Boolean(snap?.enabled),
          sessionCount: snap?.sessions.length ?? 0,
        })
      }, delayMs)
    }
    if (effects.scheduleNoteExpire) {
      if (noteTimer) clearTimeout(noteTimer)
      noteTimer = setTimeout(() => {
        noteTimer = undefined
        dispatchFsm({
          type: "NOTE_EXPIRED",
          now: Date.now(),
          hasRequests: requests().length > 0,
          pointerInside,
        })
      }, effects.scheduleNoteExpire.delayMs)
    }
    if (effects.scheduleHoldEnd) {
      if (holdTimer) clearTimeout(holdTimer)
      holdTimer = setTimeout(() => {
        holdTimer = undefined
        setNow(Date.now())
      }, effects.scheduleHoldEnd.delayMs + 16)
    }
  }

  const dispatchFsm = (event: IslandFsmEvent) => {
    const prev = fsm()
    const { state: next, effects } = reduceIslandFsm(prev, event)
    setFsm(next)
    runEffects(effects)
    if (prev.phase !== next.phase || effects.releasePointer) {
      const immediateShrink = next.phase === "collapsed" || next.phase === "hidden"
      syncSurface(immediateShrink)
    }
  }

  const applySnapshot = (next: IslandSnapshot) => {
    setSnapshot(next)
    const nowTs = Date.now()
    const activeKeys = new Set(next.requests.map((r) => r.key))
    for (const item of next.requests) {
      if (!requestSeenAt.has(item.key)) requestSeenAt.set(item.key, nowTs)
    }
    for (const key of Array.from(requestSeenAt.keys())) {
      if (!activeKeys.has(key)) requestSeenAt.delete(key)
    }
    for (const key of Array.from(questionDraftMap.keys())) {
      if (!activeKeys.has(key)) questionDraftMap.delete(key)
    }
    dispatchFsm({
      type: "SNAPSHOT",
      now: nowTs,
      enabled: next.enabled,
      sessionCount: next.sessions.length,
      requestKeys: next.requests.map((r) => r.key),
      leadRequestKey: next.requests[0]?.key ?? null,
      mainFocused: windowState().mainFocused,
      pointerInside,
    })
  }

  const applyWindowState = (next: IslandWindowState) => {
    const prev = windowState()
    if (next.revision < prev.revision) return
    setWindowState(next)
    applyCssMetrics(next)
    if (!prev.mainFocused && next.mainFocused) {
      dispatchFsm({
        type: "MAIN_FOCUSED",
        now: Date.now(),
        pointerInside,
        hasPending: pendingCount() > 0,
      })
    }
    if (prev.panelFocused && !next.panelFocused) {
      dispatchFsm({
        type: "PANEL_BLUR",
        now: Date.now(),
        hasPending: pendingCount() > 0,
      })
    }
  }

  const handleActionResult = (result: IslandActionResult) => {
    const tracked = pendingActions.get(result.actionId)
    pendingActions.delete(result.actionId)
    if (busyActionId() === result.actionId) setBusyActionId(null)
    if (result.ok) {
      setActionError("")
      if (tracked?.clearDraft && tracked.requestKey) {
        questionDraftMap.delete(tracked.requestKey)
      }
      if (result.text) {
        dispatchFsm({ type: "SHOW_NOTE", now: Date.now(), note: { ok: true, text: result.text } })
      }
    } else if (result.text) {
      setActionError(result.text)
      dispatchFsm({ type: "SHOW_NOTE", now: Date.now(), note: { ok: false, text: result.text } })
    }
  }

  const sendAction = (
    payload: IslandActionInput,
    meta?: { requestKey?: string; clearDraft?: boolean; trackBusy?: boolean },
  ) => {
    const actionId = `act_${++actionSeq}`
    const action = { ...payload, actionId } as IslandAction
    pendingActions.set(actionId, { requestKey: meta?.requestKey, clearDraft: meta?.clearDraft })
    if (meta?.trackBusy) {
      setBusyActionId(actionId)
      setActionError("")
    }
    void props.api.dispatchAction(action).catch((error) => {
      log("error", `dispatchAction failed id=${actionId} error=${String(error)}`)
      handleActionResult({
        actionId,
        ok: false,
        text: error instanceof Error ? error.message : labels().requestFailed,
      })
    })
  }

  const collapse = (reason: IslandCollapseReason) => {
    dispatchFsm({ type: "COLLAPSE", now: Date.now(), reason, hasPending: pendingCount() > 0 })
  }

  const openSession = (directory: string, sessionID: string) => {
    log("debug", `open session=${sessionID}`)
    collapse("open-session")
    sendAction({ type: "session.open", directory, sessionID })
  }

  const openMainApp = () => {
    log("debug", "open main app")
    collapse("open-main")
    sendAction({ type: "app.open-main" })
  }

  const armHover = (delay: number) => {
    if (hoverTimer) clearTimeout(hoverTimer)
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined
      if (!pointerInside || fsm().phase !== "collapsed") return
      if (velocity.isSlowOrStill(performance.now())) {
        dispatchFsm({
          type: "EXPAND",
          now: Date.now(),
          opener: "hover",
          hasRequests: pendingCount() > 0,
        })
      } else {
        armHover(HOVER_RETRY_MS)
      }
    }, delay)
  }

  const handleEnter = (x: number, y: number) => {
    pointerInside = true
    syncSurface(false)
    const nowPerf = performance.now()
    velocity.record(x, y, nowPerf)
    if (leaveTimer) {
      clearTimeout(leaveTimer)
      leaveTimer = undefined
    }
    if (fsm().phase === "collapsed") {
      const wait = Math.max(HOVER_DWELL_MS, Math.ceil(fsm().suppressHoverUntil - Date.now()))
      armHover(wait)
    }
  }

  const handleLeave = () => {
    if (!pointerInside) return
    pointerInside = false
    syncSurface(false)
    velocity.reset()
    if (hoverTimer) {
      clearTimeout(hoverTimer)
      hoverTimer = undefined
    }
    const current = fsm()
    if ((current.phase === "expanded" || current.phase === "expanding") && current.opener === "hover") {
      if (leaveTimer) clearTimeout(leaveTimer)
      leaveTimer = setTimeout(() => {
        leaveTimer = undefined
        if (!pointerInside && (fsm().phase === "expanded" || fsm().phase === "expanding") && fsm().opener === "hover") {
          collapse("hover-leave")
        }
      }, HOVER_LEAVE_GRACE_MS)
    }
  }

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

  const onDocMouseLeave = () => handleLeave()

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing) return
    if (event.key === "Escape") {
      collapse("escape")
      return
    }
    if (!expanded() || !showRequestFocus() || fsm().note || holding()) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT" || target.isContentEditable)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const digit = Number(event.key)
    if (Number.isInteger(digit) && digit >= 1 && digit <= 9 && digitHandler?.(digit)) {
      event.preventDefault()
    }
  }

  createEffect(() => {
    const activeTimer = expanded() && showRequestFocus() && !fsm().note
    if (activeTimer && !tickTimer) {
      setNow(Date.now())
      tickTimer = setInterval(() => setNow(Date.now()), 1000)
    } else if (!activeTimer && tickTimer) {
      clearInterval(tickTimer)
      tickTimer = undefined
    }
  })

  const observer = new ResizeObserver(([entry]) => {
    if (!entry || fsm().phase !== "expanded") return
    syncSurface(false)
  })

  const bindIslandRef = (el: HTMLElement) => {
    islandEl = el
  }

  const bindDrawerInnerRef = (el: HTMLElement) => {
    drawerInnerEl = el
    queueMicrotask(() => {
      if (el.isConnected) observer.observe(el)
    })
  }

  onMount(() => {
    document.addEventListener("mousemove", onDocMouseMove)
    document.documentElement.addEventListener("mouseleave", onDocMouseLeave)
    window.addEventListener("keydown", onKeyDown)

    const offSnapshot = props.api.onSnapshot(applySnapshot)
    const offWindow = props.api.onWindowState(applyWindowState)
    const offResult = props.api.onActionResult(handleActionResult)

    void props.api
      .getInitialState()
      .then((initial) => {
        if (!initial) return
        applyWindowState(initial.windowState)
        if (initial.snapshot) applySnapshot(initial.snapshot)
      })
      .catch((error) => log("error", `getInitialState failed error=${String(error)}`))

    onCleanup(() => {
      offSnapshot()
      offWindow()
      offResult()
      observer.disconnect()
      document.removeEventListener("mousemove", onDocMouseMove)
      document.documentElement.removeEventListener("mouseleave", onDocMouseLeave)
      window.removeEventListener("keydown", onKeyDown)
      clearPhaseTimers()
      clearHoverTimers()
      if (noteTimer) clearTimeout(noteTimer)
      if (holdTimer) clearTimeout(holdTimer)
      if (tickTimer) clearInterval(tickTimer)
    })
  })

  return (
    <Show when={fsm().phase !== "hidden"}>
      <div
        class="island-stage"
        data-expanded={expanded()}
        onClick={(event) => {
          if (event.target === event.currentTarget && expanded()) collapse("stage-click")
        }}
      >
        <section
          class="island"
          data-expanded={expanded()}
          data-notch={windowState().hasNotch}
          data-attention={pendingCount() > 0}
          ref={bindIslandRef}
        >
          <Show
            when={expanded()}
            fallback={
              <button
                type="button"
                class="capsule"
                aria-expanded="false"
                aria-label={labels().active}
                onClick={() =>
                  dispatchFsm({
                    type: "EXPAND",
                    now: Date.now(),
                    opener: "click",
                    hasRequests: pendingCount() > 0,
                  })
                }
              >
                <span class="wing wing-left">
                  <span class="brand-mark" aria-hidden="true">
                    <Mark class="brand-logo" />
                  </span>
                  <Show when={currentRequest()?.kind === "permission"}>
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
                  <Show when={currentRequest()?.kind === "question"}>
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

                <Show when={windowState().hasNotch}>
                  <span class="notch-spacer" aria-hidden="true" />
                </Show>

                <span class="wing wing-right">
                  <Show
                    when={pendingCount() > 0}
                    fallback={
                      <>
                        <span class="live-dot" aria-hidden="true" />
                        <span class="count-tile">{sessions().length}</span>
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

              <Show when={windowState().hasNotch}>
                <span class="notch-spacer" aria-hidden="true" />
              </Show>

              <div class="header-pills">
                <Show when={pendingCount() > 0}>
                  <button
                    type="button"
                    class="hdr-pill hdr-amber"
                    data-active={fsm().view === "request"}
                    onClick={() => {
                      dispatchFsm({ type: "LOCK_OPENER" })
                      dispatchFsm({ type: "SET_VIEW", view: "request" })
                    }}
                  >
                    <span class="pill-dot" aria-hidden="true" />
                    <span>
                      {labels().pending} {pendingCount()}
                    </span>
                  </button>
                </Show>
                <Show when={!windowState().hasNotch && (runningCount() > 0 || (pendingCount() > 0 && fsm().view === "request"))}>
                  <button
                    type="button"
                    class="hdr-pill hdr-neutral"
                    data-active={fsm().view === "sessions"}
                    onClick={() => {
                      dispatchFsm({ type: "LOCK_OPENER" })
                      dispatchFsm({
                        type: "SET_VIEW",
                        view: fsm().view === "sessions" && pendingCount() > 0 ? "request" : "sessions",
                      })
                    }}
                  >
                    <span>
                      {fsm().view === "request" && pendingCount() > 0
                        ? `${labels().viewSessions} ${sessions().length}`
                        : `${labels().working} ${runningCount()}`}
                    </span>
                  </button>
                </Show>
                <Show when={windowState().hasNotch && pendingCount() === 0 && runningCount() > 0}>
                  <button
                    type="button"
                    class="hdr-pill hdr-neutral"
                    data-active={fsm().view === "sessions"}
                    onClick={() => {
                      dispatchFsm({ type: "LOCK_OPENER" })
                      dispatchFsm({ type: "SET_VIEW", view: "sessions" })
                    }}
                  >
                    <span>
                      {labels().working} {runningCount()}
                    </span>
                  </button>
                </Show>
              </div>
            </header>
          </Show>

          <div class="island-drawer" aria-hidden={!expanded()}>
            <div class="island-drawer-inner" ref={bindDrawerInnerRef}>
              <Show when={drawerMounted()}>
                <div class="panel-divider" />
                <div class="panel-body">
                  <Show
                    when={showRequestFocus()}
                    fallback={
                      <div class="session-list" data-compact={sessions().length > 4}>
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
                                    dispatchFsm({ type: "LOCK_OPENER" })
                                    sendAction({ type: "request.promote", sessionKey: current.key })
                                    dispatchFsm({ type: "SET_VIEW", view: "request" })
                                  } else {
                                    openSession(current.directory, current.id)
                                  }
                                }}
                              >
                                <div class="row-top">
                                  <span class="row-title">{item().title}</span>
                                  <span class="project-pill">{item().projectLabel}</span>
                                  <span class="row-spacer" />
                                  <span class="row-open-hint">{labels().open} ↗</span>
                                  <span
                                    class="row-indicator"
                                    data-kind={item().requestID ? "waiting" : item().status === "retry" ? "retry" : "running"}
                                    aria-hidden="true"
                                  />
                                </div>
                                <Show when={sessions().length <= 4}>
                                  <div class="row-sub">
                                    <span
                                      class="row-status-text"
                                      data-kind={item().requestID ? "waiting" : item().status === "retry" ? "retry" : "running"}
                                    >
                                      {item().statusLabel}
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
                                dispatchFsm({ type: "LOCK_OPENER" })
                                dispatchFsm({ type: "SET_VIEW", view: "request" })
                              }}
                            >
                              {labels().backToRequest} ({pendingCount()})
                            </button>
                          </Show>
                          <span class="row-spacer" />
                          <button type="button" class="footer-btn" onClick={openMainApp}>
                            {labels().openInApp} ↗
                          </button>
                        </div>
                      </div>
                    }
                  >
                    <Show
                      when={fsm().note}
                      keyed
                      fallback={
                        <Show when={currentRequestKey()} keyed>
                          {(key) => {
                            const initial = untrack(currentRequest)
                            if (!initial) return null
                            const item = () => {
                              const current = currentRequest()
                              return current?.key === key ? current : initial
                            }
                            return (
                              <IslandRequestCard
                                item={item()}
                                labels={labels()}
                                moreCount={Math.max(0, pendingCount() - 1)}
                                holding={holding()}
                                busy={busyActionId() !== null}
                                error={actionError()}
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
                                onInteract={() => dispatchFsm({ type: "LOCK_OPENER" })}
                                onDecidePermission={(perm: IslandPermissionView, response) =>
                                  sendAction(
                                    {
                                      type: "permission.decide",
                                      directory: perm.directory,
                                      sessionID: perm.sessionID,
                                      permissionID: perm.requestID,
                                      response,
                                    },
                                    { requestKey: perm.key, trackBusy: true },
                                  )
                                }
                                onReplyQuestion={(q: IslandQuestionView, answers) =>
                                  sendAction(
                                    {
                                      type: "question.reply",
                                      directory: q.directory,
                                      sessionID: q.sessionID,
                                      requestID: q.requestID,
                                      answers,
                                    },
                                    { requestKey: q.key, clearDraft: true, trackBusy: true },
                                  )
                                }
                                onRejectQuestion={(q: IslandQuestionView) =>
                                  sendAction(
                                    {
                                      type: "question.reject",
                                      directory: q.directory,
                                      sessionID: q.sessionID,
                                      requestID: q.requestID,
                                    },
                                    { requestKey: q.key, clearDraft: true, trackBusy: true },
                                  )
                                }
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
    </Show>
  )
}
