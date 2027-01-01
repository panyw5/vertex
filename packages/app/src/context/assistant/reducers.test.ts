import { describe, expect, test } from "bun:test"
import type { Assistant, AssistantEvent, AssistantWork } from "./api"
import { isPastAssistantSession, mergeTimeline, mergeWork, updateAssistants } from "./reducers"

const assistant = (id: string, primary: boolean, created: number, updated = created): Assistant => ({
  id, primary, name: id, directory: "/assistant", standingInstructions: "", generation: 0, status: "idle",
  settings: { handoffBudget: 32_000, maxConcurrent: 3, confirmDispatch: true, notify: true, mute: false, hidden: false },
  time: { created, updated },
})
const timelineEvent = (seq: number): AssistantEvent => ({
  id: `event-${seq}`, assistantID: "ast_test", seq, kind: "notice", data: {}, time: { created: seq },
})
const work = (status: AssistantWork["status"], updated: number): AssistantWork => ({
  id: "awk_test", assistantID: "ast_test", directory: "/project", kind: "session", task: "Task", source: "brain",
  status, time: { created: 1, updated },
})

describe("assistant store reducers", () => {
  test("activation moves current back to an earlier generation without accepting stale updates", () => {
    const latest: Assistant = { ...assistant("root", true, 1, 3), brain: { advisor: "codex" }, currentSessionID: "second", generation: 2 }
    const restored = { ...latest, currentSessionID: "first", generation: 1, time: { created: 1, updated: 4 } }
    expect(isPastAssistantSession(latest, "first")).toBe(true)
    const list = updateAssistants([latest], { type: "assistant.updated", properties: { assistant: restored } })
    expect(list).toEqual([restored])
    expect(updateAssistants(list, { type: "assistant.updated", properties: { assistant: latest } })).toBe(list)
    expect(isPastAssistantSession(restored, "first")).toBe(false)
    expect(isPastAssistantSession(restored, "second")).toBe(true)
  })
  test("sorts the primary first, keeps the newest update and removes deleted assistants", () => {
    const initial = [assistant("work-b", false, 4), assistant("work-a", false, 3)]
    const primary = assistant("primary", true, 5, 8)
    const list = updateAssistants(initial, { type: "assistant.updated", properties: { assistant: primary } })
    expect(list.map((entry) => entry.id)).toEqual(["primary", "work-a", "work-b"])
    expect(updateAssistants(list, { type: "assistant.updated", properties: { assistant: assistant("primary", true, 5, 7) } })).toBe(list)
    expect(updateAssistants(list, { type: "assistant.deleted", properties: { id: "work-a" } }).map((entry) => entry.id)).toEqual(["primary", "work-b"])
  })

  test("merges overlapping history and live events in sequence order", () => {
    const list = mergeTimeline([timelineEvent(4), timelineEvent(6)], [timelineEvent(2), timelineEvent(4)])
    expect(list.map((entry) => entry.seq)).toEqual([2, 4, 6])
    expect(mergeTimeline(list, [timelineEvent(5)]).map((entry) => entry.seq)).toEqual([2, 4, 5, 6])
  })

  test("an older work response cannot overwrite a live update", () => {
    expect(mergeWork([work("running", 3)], [work("waiting_confirm", 1), work("queued", 2)])).toEqual([work("running", 3)])
    expect(mergeWork([work("running", 3)], [work("done", 4)])).toEqual([work("done", 4)])
  })
})
