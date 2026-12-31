import { describe, expect, test } from "bun:test"
import { activityRequests, activitySessions, formatElapsed, PointerVelocity, sameActivitySessions } from "./sessions"

const source = (scope: string): Parameters<typeof activitySessions>[0][number] => ({
  scope,
  directory: "/" + scope,
  state: {
    session_status: { a: { type: "busy" }, b: { type: "idle" } },
    session: [{ id: "a", title: "Running", time: { created: 1, updated: 2 } }],
    question: { b: [{ id: "q", sessionID: "b", questions: [] }] },
    permission: { b: [{ id: "p", sessionID: "b", permission: "read", patterns: [], metadata: {}, always: [] }] },
  },
})

describe("activity island sessions", () => {
  test("combines requests with status, prioritizing review even on idle sessions", () => {
    const rows = activitySessions([source("local")], () => false)
    expect(rows.map((row) => row.id)).toEqual(["b", "a"])
    expect(rows[0]?.requestID).toBe("p")
    expect(rows[1]?.title).toBe("Running")
  })

  test("skips automatic approvals, retains questions and separates backend scopes", () => {
    const rows = activitySessions([source("local"), source("remote")], (_, dir) => dir === "/local")
    expect(rows.map((row) => row.requestID)).toEqual(["q", "p", undefined, undefined])
    expect(new Set(rows.map((row) => row.key)).size).toBe(4)
  })

  test("drops archived, idle and settled sessions but keeps retries", () => {
    const item = source("local")
    item.state.session[0]!.time.archived = 3
    item.state.question.b = []
    item.state.session_status.c = { type: "retry", message: "", attempt: 1, next: 10 }
    expect(activitySessions([item], () => true).map((row) => row.id)).toEqual(["c"])
  })

  test("excludes subagent sessions (parentID) and agent-initiated ACP delegations (external)", () => {
    const item = source("local")
    item.state.session.push(
      { id: "sub", title: "Subagent", time: { created: 1, updated: 5 }, parentID: "a" },
      {
        id: "acp",
        title: "Delegated Codex",
        time: { created: 1, updated: 6 },
        external: {
          advisor: "codex",
          sourceMessageID: "m1",
          sourcePartID: "p1",
          callID: "c1",
          historical: false,
        },
      },
    )
    item.state.session_status.sub = { type: "busy" }
    item.state.session_status.acp = { type: "busy" }
    const ids = activitySessions([item], () => false).map((row) => row.id)
    expect(ids).toEqual(["b", "a"])
  })

  test("extracts ordered pending requests prioritizing permissions over questions", () => {
    const rows = activitySessions([source("local"), source("remote")], (_, dir) => dir === "/local")
    const reqs = activityRequests(rows)
    expect(reqs.map((r) => `${r.kind}:${r.requestID}`)).toEqual(["question:q", "permission:p"])
  })

  test("filters fast pointer sweeps and accepts slow or resting hovers", () => {
    const v = new PointerVelocity()
    v.record(0, 0, 100)
    // 100px in 20ms = 5 px/ms (> 1.2 px/ms threshold)
    v.record(100, 0, 120)
    expect(v.isSlowOrStill(130)).toBe(false)
    // Resting past 50ms counts as still
    expect(v.isSlowOrStill(180)).toBe(true)

    v.reset()
    v.record(0, 0, 200)
    // 10px in 40ms = 0.25 px/ms (< 1.2 px/ms)
    v.record(10, 0, 240)
    expect(v.isSlowOrStill(250)).toBe(true)
  })

  test("formats elapsed durations concisely", () => {
    expect(formatElapsed(0)).toBe("0s")
    expect(formatElapsed(12_400)).toBe("12s")
    expect(formatElapsed(125_000)).toBe("2m")
    expect(formatElapsed(3_720_000)).toBe("1h 2m")
  })

  test("treats session lists with identical visible fields as equal even if updated timestamp changes", () => {
    const s1 = source("local")
    const s2 = source("local")
    s2.state.session[0]!.time.updated = 999
    const a = activitySessions([s1], () => false)
    const b = activitySessions([s2], () => false)
    expect(sameActivitySessions(a, b)).toBe(true)

    s2.state.session[0]!.title = "Renamed"
    const c = activitySessions([s2], () => false)
    expect(sameActivitySessions(a, c)).toBe(false)
  })
})
