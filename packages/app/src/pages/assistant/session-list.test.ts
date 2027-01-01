import { expect, test } from "bun:test"
import { sessionRows } from "./session-list"

const history = [
  { sessionID: "new", title: "Plans", generation: 2, startReason: "manual", timeStarted: 20, current: false },
  {
    sessionID: "old",
    title: "Notes",
    generation: 1,
    startReason: "initial",
    timeStarted: 10,
    timeUpdated: 30,
    current: true,
    preview: "Draft",
  },
]

test("reactivated sessions sort by activity or creation, including legacy responses", () => {
  expect(sessionRows(history, "", "recent").map((row) => row.id)).toEqual(["old", "new"])
  expect(sessionRows(history, "", "created").map((row) => row.id)).toEqual(["new", "old"])
})

test("session search trims and matches titles and previews case-insensitively", () => {
  expect(sessionRows(history, "  DRAFT ", "recent").map((row) => row.id)).toEqual(["old"])
  expect(sessionRows(history, "plan", "created").map((row) => row.id)).toEqual(["new"])
  expect(sessionRows(history, "missing", "created")).toEqual([])
})
