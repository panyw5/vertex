import { describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Schema } from "effect"
import { Agent } from "@/agent/agent"
import { ProjectTask } from "@/project-task/service"
import { MessageID, SessionID } from "@/session/schema"
import { ProjectTaskCreateTool, ProjectTaskUpdateTool } from "@/tool/project-task"
import updateDescription from "@/tool/project_task_update.txt"
import type { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(ProjectTask.defaultLayer, Agent.defaultLayer, Truncate.defaultLayer))

function context(ask: Tool.Context["ask"]): Tool.Context {
  return {
    sessionID: SessionID.make("ses_project_task"),
    messageID: MessageID.ascending(),
    agent: "build",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask,
  }
}

describe("project task status safety", () => {
  test("update instructions explicitly require user approval for both terminal statuses", () => {
    const approval = updateDescription.split("\n").filter((line) => /user explicitly asks|approves/i.test(line))
    for (const status of ["done", "archived"]) expect(approval.join("\n")).toContain(status)
  })

  it.instance("create rejects done and archived at both the tool schema and service boundary", () =>
    Effect.gen(function* () {
      const create = yield* (yield* ProjectTaskCreateTool).init()
      const tasks = yield* ProjectTask.Service
      const valid = Schema.is(create.parameters)
      expect(valid({ title: "Start", status: "in_progress" })).toBe(true)
      for (const status of ["done", "archived"] as const) {
        const input = { title: "Invalid", status }
        expect(valid(input)).toBe(false)
        const error = yield* Effect.flip(tasks.create(input))
        expect(error._tag).toBe("ProjectTask.InvalidMountError")
      }
      expect(yield* tasks.list({ includeArchived: true })).toEqual([])
    }),
  )

  it.instance("create defaults to open and update only changes status on explicit input", () =>
    Effect.gen(function* () {
      const create = yield* (yield* ProjectTaskCreateTool).init()
      const update = yield* (yield* ProjectTaskUpdateTool).init()
      const tasks = yield* ProjectTask.Service
      const ctx = context(() => Effect.void)
      expect(update.description).toMatch(/do not mark.*done.*user explicitly asks.*approves/i)
      yield* create.execute({ title: "Start" }, ctx)
      const [task] = yield* tasks.list()
      const taskID = task.id
      expect(task.status).toBe("open")
      yield* update.execute({ taskID, title: "Finished" }, ctx)
      expect((yield* tasks.get(taskID)).status).toBe("open")
      yield* update.execute({ taskID, status: "in_progress" }, ctx)
      yield* update.execute({ taskID, description: "All work complete" }, ctx)
      expect((yield* tasks.get(taskID)).status).toBe("in_progress")
      const empty = yield* update.execute({ taskID }, ctx)
      expect(empty.metadata.task).toBeNull()
      expect((yield* tasks.get(taskID)).status).toBe("in_progress")
      for (const status of ["done", "archived"] as const) {
        yield* update.execute({ taskID, status }, ctx)
        expect((yield* tasks.get(taskID)).status).toBe(status)
      }
    }),
  )

  it.instance("denied update permissions prevent both terminal transitions", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const task = yield* tasks.create({ title: "Keep open" })
      const update = yield* (yield* ProjectTaskUpdateTool).init()
      const requests: Array<Pick<Parameters<Tool.Context["ask"]>[0], "permission" | "metadata">> = []
      const ctx = context((request) => {
        requests.push({ permission: request.permission, metadata: request.metadata })
        return Effect.die(new Error("denied"))
      })
      for (const status of ["done", "archived"] as const) {
        const result = yield* Effect.exit(update.execute({ taskID: task.id, status }, ctx))
        expect(Exit.isFailure(result)).toBe(true)
        expect((yield* tasks.get(task.id)).status).toBe("open")
      }
      expect(requests).toEqual([
        { permission: "project_task_update", metadata: { taskID: task.id, status: "done" } },
        { permission: "project_task_update", metadata: { taskID: task.id, status: "archived" } },
      ])
    }),
  )
})
