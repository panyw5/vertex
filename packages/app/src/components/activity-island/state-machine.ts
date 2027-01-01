import {
  ISLAND_SHRINK_DELAY_MS,
  type IslandNote,
  type IslandOpener,
  type IslandPhase,
  type IslandView,
} from "./protocol"
import { NOTE_DURATION_MS, REQUEST_HOLD_MS } from "./sessions"

export type IslandCollapseReason =
  | "user-collapse"
  | "escape"
  | "header-click"
  | "stage-click"
  | "hover-leave"
  | "blur"
  | "main-focused"
  | "requests-cleared"
  | "open-session"
  | "open-main"
  | "empty"

export type IslandFsmState = {
  phase: IslandPhase
  view: IslandView
  opener: IslandOpener
  foldedByUser: boolean
  holdingUntil: number
  note: (IslandNote & { expiresAt: number }) | null
  transitionId: number
  suppressHoverUntil: number
  lastLeadRequestKey: string | null
  knownRequestKeys: string[]
  prevPendingCount: number
}

export type IslandFsmEvent =
  | {
      type: "SNAPSHOT"
      now: number
      enabled: boolean
      sessionCount: number
      requestKeys: string[]
      leadRequestKey: string | null
      mainFocused: boolean
      pointerInside: boolean
    }
  | {
      type: "EXPAND"
      now: number
      opener: IslandOpener
      view?: IslandView
      hasRequests: boolean
      immediate?: boolean
    }
  | {
      type: "EXPAND_COMMIT"
      transitionId: number
    }
  | {
      type: "COLLAPSE"
      now: number
      reason: IslandCollapseReason
      hasPending: boolean
    }
  | {
      type: "COLLAPSE_SETTLED"
      transitionId: number
      enabled: boolean
      sessionCount: number
    }
  | {
      type: "SET_VIEW"
      view: IslandView
    }
  | {
      type: "LOCK_OPENER"
    }
  | {
      type: "SHOW_NOTE"
      now: number
      note: IslandNote
      durationMs?: number
    }
  | {
      type: "NOTE_EXPIRED"
      now: number
      hasRequests: boolean
      pointerInside: boolean
    }
  | {
      type: "MAIN_FOCUSED"
      now: number
      pointerInside: boolean
      hasPending: boolean
    }
  | {
      type: "PANEL_BLUR"
      now: number
      hasPending: boolean
    }

export type IslandFsmEffects = {
  requestExpandCommit?: number
  scheduleCollapseSettle?: { transitionId: number; delayMs: number }
  scheduleNoteExpire?: { delayMs: number }
  scheduleHoldEnd?: { delayMs: number }
  cancelPhaseTimer?: boolean
  releasePointer?: boolean
  log?: string
}

export type IslandFsmResult = {
  state: IslandFsmState
  effects: IslandFsmEffects
}

export function createInitialIslandFsmState(): IslandFsmState {
  return {
    phase: "hidden",
    view: "request",
    opener: "hover",
    foldedByUser: false,
    holdingUntil: 0,
    note: null,
    transitionId: 0,
    suppressHoverUntil: 0,
    lastLeadRequestKey: null,
    knownRequestKeys: [],
    prevPendingCount: 0,
  }
}

export function isDrawerMountedPhase(phase: IslandPhase): boolean {
  return phase === "expanding" || phase === "expanded" || phase === "collapsing"
}

export function isExpandedVisualPhase(phase: IslandPhase): boolean {
  return phase === "expanded"
}

function isExplicitFold(reason: IslandCollapseReason): boolean {
  return reason === "user-collapse" || reason === "escape" || reason === "header-click" || reason === "stage-click"
}

function beginExpand(
  state: IslandFsmState,
  opener: IslandOpener,
  view: IslandView | undefined,
  hasRequests: boolean,
  immediate: boolean,
): IslandFsmResult {
  const foldedByUser = opener === "click" || opener === "hover" ? false : state.foldedByUser
  const targetView: IslandView = view ?? (hasRequests || state.note ? "request" : "sessions")

  if (state.phase === "expanded") {
    const nextOpener =
      opener === "click" || (opener === "request" && state.opener === "hover") ? opener : state.opener
    return {
      state: {
        ...state,
        foldedByUser,
        opener: nextOpener,
        view: view ?? state.view,
      },
      effects: {},
    }
  }

  const nextId = state.transitionId + 1
  // If drawer is already mounted (expanding or collapsing), commit immediately without waiting for 0fr initial frame.
  if (immediate || state.phase === "expanding" || state.phase === "collapsing") {
    return {
      state: {
        ...state,
        phase: "expanded",
        opener,
        view: targetView,
        foldedByUser,
        transitionId: nextId,
      },
      effects: {
        cancelPhaseTimer: true,
        log: `expanded opener=${opener} view=${targetView} immediate=true`,
      },
    }
  }

  return {
    state: {
      ...state,
      phase: "expanding",
      opener,
      view: targetView,
      foldedByUser,
      transitionId: nextId,
    },
    effects: {
      cancelPhaseTimer: true,
      requestExpandCommit: nextId,
      log: `expanding opener=${opener} view=${targetView} id=${nextId}`,
    },
  }
}

function beginCollapse(
  state: IslandFsmState,
  now: number,
  reason: IslandCollapseReason,
  hasPending: boolean,
): IslandFsmResult {
  const foldedByUser = isExplicitFold(reason) && hasPending ? true : state.foldedByUser

  if (state.phase === "hidden" || state.phase === "collapsed") {
    return {
      state: { ...state, foldedByUser, holdingUntil: 0 },
      effects: { releasePointer: true },
    }
  }

  const nextId = state.transitionId + 1
  return {
    state: {
      ...state,
      phase: "collapsing",
      opener: "hover",
      foldedByUser,
      holdingUntil: 0,
      transitionId: nextId,
      suppressHoverUntil: now + 450,
    },
    effects: {
      cancelPhaseTimer: true,
      releasePointer: true,
      scheduleCollapseSettle: { transitionId: nextId, delayMs: ISLAND_SHRINK_DELAY_MS },
      log: `collapse reason=${reason} foldedByUser=${foldedByUser} pending=${hasPending} id=${nextId}`,
    },
  }
}

export function reduceIslandFsm(state: IslandFsmState, event: IslandFsmEvent): IslandFsmResult {
  switch (event.type) {
    case "SNAPSHOT": {
      const active = event.enabled && event.sessionCount > 0
      const known = new Set(state.knownRequestKeys)
      const added = event.requestKeys.filter((key) => !known.has(key))
      const nextKnown = Array.from(new Set([...state.knownRequestKeys, ...event.requestKeys]))
      const hasRequests = event.requestKeys.length > 0
      const lead = event.leadRequestKey

      let next: IslandFsmState = {
        ...state,
        knownRequestKeys: nextKnown,
        prevPendingCount: event.requestKeys.length,
        lastLeadRequestKey: lead,
        foldedByUser: hasRequests ? state.foldedByUser : false,
      }

      if (!active) {
        if (next.phase === "hidden") {
          return { state: { ...next, note: null, holdingUntil: 0 }, effects: {} }
        }
        if (next.phase === "collapsed") {
          return {
            state: { ...next, phase: "hidden", note: null, holdingUntil: 0 },
            effects: { cancelPhaseTimer: true, releasePointer: true, log: "hidden reason=snapshot-empty" },
          }
        }
        return beginCollapse({ ...next, note: null }, event.now, "empty", false)
      }

      // Transition hidden -> collapsed when first active session arrives.
      if (next.phase === "hidden") {
        next = { ...next, phase: "collapsed" }
      }

      const effects: IslandFsmEffects = {}

      // Anti-misclick hold when the active request changes while user is looking at an expanded card.
      if (
        state.lastLeadRequestKey &&
        lead &&
        lead !== state.lastLeadRequestKey &&
        next.phase === "expanded" &&
        !next.note
      ) {
        next = { ...next, holdingUntil: event.now + REQUEST_HOLD_MS }
        effects.scheduleHoldEnd = { delayMs: REQUEST_HOLD_MS }
        effects.log = `lead-changed holdMs=${REQUEST_HOLD_MS} next=${lead}`
      }

      // Auto-expand when a new request arrives while main window is unfocused.
      if (added.length > 0 && lead) {
        const viewingRequest = (next.phase === "expanded" || next.phase === "expanding") && next.view === "request"
        const viewingSessionsWithPending =
          (next.phase === "expanded" || next.phase === "expanding") &&
          next.view === "sessions" &&
          state.prevPendingCount > 0
        if (!viewingRequest && !viewingSessionsWithPending && !next.foldedByUser && !event.mainFocused) {
          const expanded = beginExpand(next, "request", "request", true, false)
          return {
            state: expanded.state,
            effects: { ...effects, ...expanded.effects },
          }
        }
      }

      // Requests cleared while viewing request card without a feedback note.
      if (!lead && next.view === "request" && !next.note) {
        next = { ...next, view: "sessions" }
        if ((next.phase === "expanded" || next.phase === "expanding") && next.opener === "request") {
          if (event.pointerInside) {
            next = { ...next, opener: "hover" }
            effects.log = "requests-cleared switch-opener=hover"
          } else {
            return beginCollapse(next, event.now, "requests-cleared", false)
          }
        }
      }

      return { state: next, effects }
    }

    case "EXPAND": {
      if (state.phase === "hidden") return { state, effects: {} }
      return beginExpand(state, event.opener, event.view, event.hasRequests, Boolean(event.immediate))
    }

    case "EXPAND_COMMIT": {
      if (state.phase !== "expanding" || state.transitionId !== event.transitionId) {
        return { state, effects: {} }
      }
      return {
        state: { ...state, phase: "expanded" },
        effects: { log: `expanded opener=${state.opener} view=${state.view} id=${event.transitionId}` },
      }
    }

    case "COLLAPSE": {
      return beginCollapse(state, event.now, event.reason, event.hasPending)
    }

    case "COLLAPSE_SETTLED": {
      if (state.phase !== "collapsing" || state.transitionId !== event.transitionId) {
        return { state, effects: {} }
      }
      const nextPhase: IslandPhase = event.enabled && event.sessionCount > 0 ? "collapsed" : "hidden"
      return {
        state: { ...state, phase: nextPhase, holdingUntil: 0 },
        effects: {
          releasePointer: true,
          log: `collapse-settled phase=${nextPhase} id=${event.transitionId}`,
        },
      }
    }

    case "SET_VIEW": {
      return { state: { ...state, view: event.view }, effects: {} }
    }

    case "LOCK_OPENER": {
      if (state.phase === "expanded" && state.opener === "hover") {
        return { state: { ...state, opener: "click" }, effects: {} }
      }
      return { state, effects: {} }
    }

    case "SHOW_NOTE": {
      const durationMs = event.durationMs ?? NOTE_DURATION_MS
      return {
        state: {
          ...state,
          note: { ...event.note, expiresAt: event.now + durationMs },
        },
        effects: {
          scheduleNoteExpire: { delayMs: durationMs },
          log: `note ok=${event.note.ok}`,
        },
      }
    }

    case "NOTE_EXPIRED": {
      if (!state.note) return { state, effects: {} }
      const cleared: IslandFsmState = { ...state, note: null }
      if ((cleared.phase === "expanded" || cleared.phase === "expanding") && cleared.opener === "request" && !event.hasRequests) {
        if (event.pointerInside) {
          return {
            state: { ...cleared, view: "sessions", opener: "hover" },
            effects: { log: "note-expired switch-opener=hover" },
          }
        }
        return beginCollapse({ ...cleared, view: "sessions" }, event.now, "requests-cleared", false)
      }
      return {
        state: event.hasRequests ? cleared : { ...cleared, view: "sessions" },
        effects: {},
      }
    }

    case "MAIN_FOCUSED": {
      if ((state.phase === "expanded" || state.phase === "expanding") && state.opener === "request" && !event.pointerInside) {
        return beginCollapse(state, event.now, "main-focused", event.hasPending)
      }
      return {
        state,
        effects: state.phase === "collapsed" ? { releasePointer: true } : {},
      }
    }

    case "PANEL_BLUR": {
      if ((state.phase === "expanded" || state.phase === "expanding") && state.opener !== "request") {
        return beginCollapse(state, event.now, "blur", event.hasPending)
      }
      return { state, effects: {} }
    }
  }
}
