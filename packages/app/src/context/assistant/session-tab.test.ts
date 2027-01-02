import { describe, expect, test } from "bun:test"
import type { SessionBarTab } from "@/context/layout"
import { retargetAssistantTab } from "./session-tab"

const root = { directory: "/assistants/root", id: "current", title: "Old title", server: "sidecar" }
const next = { directory: root.directory, id: "new", server: "sidecar" }
const project = (id: string) => ({ directory: "/project", id })
const local = (tab: SessionBarTab) => tab.server === "sidecar"

describe("assistant session tab", () => {
  test("retargets in place on rotation, without inheriting the previous title", () => {
    const tabs = [project("before"), root, project("after")]
    expect(retargetAssistantTab(tabs, next, local)).toEqual({
      stale: [root],
      tabs: [tabs[0], next, tabs[2]],
    })
  })

  test("moves back to an earlier session without duplicating an existing target", () => {
    const past = { ...root, id: "past", title: "Historical session" }
    expect(retargetAssistantTab([root, project("other"), past], { ...next, id: past.id }, local)?.tabs).toEqual([
      past,
      project("other"),
    ])
  })

  test("ignores other assistants, other servers, and child sessions", () => {
    expect(retargetAssistantTab([
      { ...root, id: "other-assistant", directory: "/assistants/other" },
      { ...root, id: "remote", server: "ssh:other" },
      { ...root, id: "child", parentID: root.id },
    ], next, local)).toBeUndefined()
  })

  test("focusing the same session requires no replacement", () => {
    expect(retargetAssistantTab([root], root, local)).toBeUndefined()
  })
})
