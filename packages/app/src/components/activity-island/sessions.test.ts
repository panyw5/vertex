import { describe, expect, test } from "bun:test"
import {
  activityRequests,
  activitySessions,
  formatElapsed,
  orderRequestQueue,
  PointerVelocity,
  promoteRequestInQueue,
  sameActivitySessions,
  sameIslandRequestItem,
  sameIslandRequests,
} from "./sessions"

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

  test("extracts all pending requests per session (permissions and questions)", () => {
    const rows = activitySessions([source("local"), source("remote")], (_, dir) => dir === "/local")
    const reqs = activityRequests(rows)
    expect(reqs.map((r) => `${r.session.directory}:${r.kind}:${r.requestID}`)).toEqual([
      "/local:question:q",
      "/remote:permission:p",
      "/remote:question:q",
    ])
  })

  test("queues newly arriving requests behind the currently viewed request instead of displacing it", () => {
    const s1 = source("local")
    s1.state.session.push({ id: "b", title: "Session B", time: { created: 1, updated: 10 } })
    s1.state.permission.b = []
    const initialRows = activitySessions([s1], () => false)
    const first = orderRequestQueue([], activityRequests(initialRows))
    expect(first.map((r) => `${r.kind}:${r.requestID}`)).toEqual(["question:q"])

    // A newer permission arrives on another session with a much newer updated timestamp.
    const s2 = source("remote")
    s2.state.session.push({ id: "b", title: "Newer Session", time: { created: 1, updated: 999 } })
    s2.state.question.b = []
    const nextRows = activitySessions([s1, s2], () => false)
    // Raw session sort puts newer session first, but FIFO queue keeps the currently active question first.
    const queued = orderRequestQueue(
      first.map((r) => r.key),
      activityRequests(nextRows),
    )
    expect(queued.map((r) => `${r.session.directory}:${r.kind}:${r.requestID}`)).toEqual([
      "/local:question:q",
      "/remote:permission:p",
    ])

    // Once the first request finishes, the queued request advances to the front.
    s1.state.question.b = []
    const afterDone = orderRequestQueue(
      queued.map((r) => r.key),
      activityRequests(activitySessions([s1, s2], () => false)),
    )
    expect(afterDone.map((r) => `${r.session.directory}:${r.kind}:${r.requestID}`)).toEqual(["/remote:permission:p"])
  })

  test("promotes a user-selected request to the front while preserving order of the rest", () => {
    expect(promoteRequestInQueue(["a", "b", "c"], "c")).toEqual(["c", "a", "b"])
    expect(promoteRequestInQueue(["a", "b", "c"], "a")).toEqual(["a", "b", "c"])
    expect(promoteRequestInQueue(["a", "b", "c"], "missing")).toEqual(["a", "b", "c"])
  })

  test("treats request items with unchanged visible fields as equal across unrelated updates", () => {
    const s1 = source("local")
    const s2 = source("local")
    s2.state.session[0]!.time.updated = 999
    const r1 = activityRequests(activitySessions([s1], () => false))
    const r2 = activityRequests(activitySessions([s2], () => false))
    expect(sameIslandRequests(r1, r2)).toBe(true)
    expect(sameIslandRequestItem(r1[0], r2[0])).toBe(true)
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

  test("detects question content updates in sameIslandRequestItem and sameActivitySessions", () => {
    const first = activitySessions(
      [
        {
          scope: "local",
          directory: "/repo",
          state: {
            session_status: { ses_1: { type: "busy" } },
            session: [{ id: "ses_1", title: "Session", time: { created: 1, updated: 10 } }],
            permission: {},
            question: {
              ses_1: [
                {
                  id: "que_1",
                  sessionID: "ses_1",
                  questions: [{ question: "Step 1?", header: "Confirm", options: [{ label: "Yes", description: "" }] }],
                },
              ],
            },
          },
        },
      ],
      () => false,
    )
    const updated = activitySessions(
      [
        {
          scope: "local",
          directory: "/repo",
          state: {
            session_status: { ses_1: { type: "busy" } },
            session: [{ id: "ses_1", title: "Session", time: { created: 1, updated: 11 } }],
            permission: {},
            question: {
              ses_1: [
                {
                  id: "que_1",
                  sessionID: "ses_1",
                  questions: [{ question: "Step 2?", header: "Confirm", options: [{ label: "Yes", description: "" }] }],
                },
              ],
            },
          },
        },
      ],
      () => false,
    )
    expect(sameActivitySessions(first, updated)).toBe(false)
    expect(sameIslandRequestItem(activityRequests(first)[0], activityRequests(updated)[0])).toBe(false)
  })
})
