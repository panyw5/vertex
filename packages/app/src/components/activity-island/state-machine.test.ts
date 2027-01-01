import { describe, expect, test } from "bun:test"
import { createInitialIslandFsmState, reduceIslandFsm } from "./state-machine"

describe("activity island FSM", () => {
  test("transitions hidden -> collapsed -> expanding -> expanded -> collapsing -> hidden cleanly", () => {
    let state = createInitialIslandFsmState()

    // First active session moves hidden -> collapsed.
    let res = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 1000,
      enabled: true,
      sessionCount: 1,
      requestKeys: [],
      leadRequestKey: null,
      mainFocused: true,
      pointerInside: false,
    })
    state = res.state
    expect(state.phase).toBe("collapsed")

    // Hover expands asynchronously via transitionId.
    res = reduceIslandFsm(state, {
      type: "EXPAND",
      now: 1100,
      opener: "hover",
      hasRequests: false,
    })
    state = res.state
    expect(state.phase).toBe("expanding")
    expect(res.effects.requestExpandCommit).toBe(state.transitionId)

    // Stale commit with wrong transitionId is ignored.
    res = reduceIslandFsm(state, { type: "EXPAND_COMMIT", transitionId: state.transitionId - 1 })
    expect(res.state.phase).toBe("expanding")

    // Matching commit moves to expanded.
    res = reduceIslandFsm(state, { type: "EXPAND_COMMIT", transitionId: state.transitionId })
    state = res.state
    expect(state.phase).toBe("expanded")

    // Collapse schedules settle timer.
    res = reduceIslandFsm(state, {
      type: "COLLAPSE",
      now: 1500,
      reason: "hover-leave",
      hasPending: false,
    })
    state = res.state
    expect(state.phase).toBe("collapsing")
    expect(res.effects.scheduleCollapseSettle?.transitionId).toBe(state.transitionId)

    // Sessions drop to 0 before settle -> settles into hidden.
    res = reduceIslandFsm(state, {
      type: "COLLAPSE_SETTLED",
      transitionId: state.transitionId,
      enabled: true,
      sessionCount: 0,
    })
    expect(res.state.phase).toBe("hidden")
  })

  test("ignores stale collapse settle when re-expanded mid-collapse", () => {
    let state = createInitialIslandFsmState()
    state = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 1000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_1"],
      leadRequestKey: "req_1",
      mainFocused: false,
      pointerInside: false,
    }).state
    state = reduceIslandFsm(state, { type: "EXPAND_COMMIT", transitionId: state.transitionId }).state
    expect(state.phase).toBe("expanded")

    const collapsed = reduceIslandFsm(state, {
      type: "COLLAPSE",
      now: 1200,
      reason: "hover-leave",
      hasPending: true,
    })
    const staleCollapseId = collapsed.state.transitionId
    expect(collapsed.state.phase).toBe("collapsing")

    // Re-expand during collapse commits immediately (drawer already mounted) and bumps transitionId.
    const reopened = reduceIslandFsm(collapsed.state, {
      type: "EXPAND",
      now: 1300,
      opener: "click",
      hasRequests: true,
    })
    expect(reopened.state.phase).toBe("expanded")
    expect(reopened.effects.cancelPhaseTimer).toBe(true)

    // Old collapse settle firing late is discarded.
    const afterStale = reduceIslandFsm(reopened.state, {
      type: "COLLAPSE_SETTLED",
      transitionId: staleCollapseId,
      enabled: true,
      sessionCount: 1,
    })
    expect(afterStale.state.phase).toBe("expanded")
  })

  test("suppresses auto-expand when main window is focused or folded by user", () => {
    let state = createInitialIslandFsmState()
    state = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 1000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_1"],
      leadRequestKey: "req_1",
      mainFocused: true,
      pointerInside: false,
    }).state
    expect(state.phase).toBe("collapsed")

    // New request arrives while unfocused -> auto-expands.
    state = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 2000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_1", "req_2"],
      leadRequestKey: "req_1",
      mainFocused: false,
      pointerInside: false,
    }).state
    expect(state.phase).toBe("expanding")
    state = reduceIslandFsm(state, { type: "EXPAND_COMMIT", transitionId: state.transitionId }).state

    // User explicitly folds while pending -> foldedByUser stays true and suppresses next auto-expand.
    state = reduceIslandFsm(state, {
      type: "COLLAPSE",
      now: 2500,
      reason: "user-collapse",
      hasPending: true,
    }).state
    state = reduceIslandFsm(state, {
      type: "COLLAPSE_SETTLED",
      transitionId: state.transitionId,
      enabled: true,
      sessionCount: 1,
    }).state
    expect(state.foldedByUser).toBe(true)

    const next = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 3000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_1", "req_2", "req_3"],
      leadRequestKey: "req_1",
      mainFocused: false,
      pointerInside: false,
    })
    expect(next.state.phase).toBe("collapsed")
  })

  test("activates anti-misclick hold on lead change and collapses on note expiry when requests cleared", () => {
    let state = createInitialIslandFsmState()
    state = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 1000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_1", "req_2"],
      leadRequestKey: "req_1",
      mainFocused: false,
      pointerInside: false,
    }).state
    state = reduceIslandFsm(state, { type: "EXPAND_COMMIT", transitionId: state.transitionId }).state

    // Lead switches to req_2 while expanded -> holdingUntil set.
    const switched = reduceIslandFsm(state, {
      type: "SNAPSHOT",
      now: 2000,
      enabled: true,
      sessionCount: 1,
      requestKeys: ["req_2"],
      leadRequestKey: "req_2",
      mainFocused: false,
      pointerInside: false,
    })
    expect(switched.state.holdingUntil).toBeGreaterThan(2000)
    expect(switched.effects.scheduleHoldEnd).toBeDefined()

    // Show note after answering last request, then note expires with no remaining requests -> collapses.
    const noted = reduceIslandFsm(switched.state, {
      type: "SHOW_NOTE",
      now: 2500,
      note: { ok: true, text: "Approved" },
    })
    expect(noted.state.note?.text).toBe("Approved")

    const expired = reduceIslandFsm(noted.state, {
      type: "NOTE_EXPIRED",
      now: 3700,
      hasRequests: false,
      pointerInside: false,
    })
    expect(expired.state.note).toBeNull()
    expect(expired.state.phase).toBe("collapsing")
  })
})
