import { describe, expect, spyOn, test } from "bun:test"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import path from "node:path"
import { Effect, Layer } from "effect"
import { eq } from "drizzle-orm"
import { InstanceState } from "@/effect/instance-state"
import { ProjectTask } from "@/project-task/service"
import * as ProjectTaskRepository from "@/project-task/repository"
import { ProjectTaskTable } from "@/project-task/project-task.sql"
import {
  descriptionRelativePath,
  INITIAL_PROGRESS_CONTENT,
  progressRelativePath,
} from "@/project-task/description-file"
import { ProjectTaskID } from "@/project-task/schema"
import { formatProjectTaskFullContext } from "@/project-task/context"
import { Session } from "@/session/session"
import { Todo } from "@/session/todo"
import { Database } from "@/storage/db"
import { provideTmpdirInstance, withTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const layer = Layer.mergeAll(
  ProjectTask.defaultLayer,
  Session.defaultLayer,
  Todo.defaultLayer,
  CrossSpawnSpawner.defaultLayer,
)
const it = testEffect(layer)

describe("ProjectTask lifecycle", () => {
  it.instance("isolates reads, writes and mounts across projects after rebuilding the service", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const sessions = yield* Session.Service
      const first = yield* tasks.create({ title: "First", description: "First brief" })
      const parent = yield* sessions.create({ title: "First session" })
      yield* tasks.mount({ sessionID: parent.id, taskID: first.id })
      yield* tasks.update(first.id, { title: "Edited", status: "in_progress", progressContent: "First log" })

      yield* provideTmpdirInstance(() =>
        Effect.gen(function* () {
          const other = yield* tasks.create({ title: "Other", description: "Other brief" })
          expect(other.projectID).not.toBe(first.projectID)
          const chat = yield* sessions.create({ title: "Other session" })
          yield* tasks.mount({ sessionID: chat.id, taskID: other.id })
          yield* tasks.update(other.id, { description: "Revised brief" })
          expect(yield* tasks.list()).toEqual([yield* tasks.get(other.id)])
          expect((yield* tasks.detail(other.id)).description).toBe("Revised brief")

          const missing = { _tag: "ProjectTask.NotFoundError", taskID: first.id }
          expect(yield* Effect.flip(tasks.get(first.id))).toMatchObject(missing)
          expect(yield* Effect.flip(tasks.detail(first.id))).toMatchObject(missing)
          expect(yield* Effect.flip(tasks.update(first.id, { description: "Wrong project" }))).toMatchObject(missing)
          expect(yield* Effect.flip(tasks.archive(first.id))).toMatchObject(missing)
          expect(yield* Effect.flip(tasks.mount({ sessionID: chat.id, taskID: first.id }))).toMatchObject(missing)
          const error = yield* Effect.flip(tasks.mount({ sessionID: parent.id, taskID: other.id }))
          expect(error._tag).toBe("ProjectTask.InvalidMountError")
          expect((yield* sessions.get(chat.id)).mountedTaskID).toBe(other.id)
        }),
      )

      yield* Effect.gen(function* () {
        const fresh = yield* ProjectTask.Service
        expect(fresh).not.toBe(tasks)
        const saved = yield* fresh.get(first.id)
        expect(saved).toMatchObject({ title: "Edited", description: "First brief", status: "in_progress" })
        expect(yield* fresh.list()).toEqual([saved])
        const detail = yield* fresh.detail(first.id)
        expect(detail.progressContent).toBe("First log")
        expect(detail.sessions.map((s) => s.sessionID)).toEqual([parent.id])
      }).pipe(Effect.provide(Layer.fresh(ProjectTask.defaultLayer)))
    }),
  )

  it.instance("switching mounts moves only that session's todos and unmount removes its rollup", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const sessions = yield* Session.Service
      const todos = yield* Todo.Service
      const first = yield* tasks.create({ title: "First" })
      const next = yield* tasks.create({ title: "Next" })
      const a = yield* sessions.create({ title: "A" })
      const b = yield* sessions.create({ title: "B" })
      const completed = { content: "Ship A", status: "completed", priority: "high" }
      const pending = { content: "Review B", status: "pending", priority: "low" }
      yield* tasks.mount({ sessionID: a.id, taskID: first.id })
      yield* tasks.mount({ sessionID: b.id, taskID: first.id })
      yield* todos.update({ sessionID: a.id, todos: [completed] })
      yield* todos.update({ sessionID: b.id, todos: [pending] })
      const both = yield* tasks.detail(first.id)
      expect(both.progress).toEqual({ total: 2, completed: 1, pending: 1, inProgress: 0, cancelled: 0 })
      expect(both.sessions.find((s) => s.sessionID === a.id)?.todos).toEqual([completed])
      expect(both.sessions.find((s) => s.sessionID === b.id)?.todos).toEqual([pending])

      yield* tasks.mount({ sessionID: a.id, taskID: next.id })
      expect((yield* sessions.get(a.id)).mountedTaskID).toBe(next.id)
      expect((yield* tasks.detail(first.id)).sessions.map((s) => s.sessionID)).toEqual([b.id])
      expect((yield* tasks.get(first.id)).progress).toMatchObject({ total: 1, pending: 1 })
      expect((yield* tasks.get(next.id)).progress).toMatchObject({ total: 1, completed: 1 })
      yield* tasks.mount({ sessionID: a.id, taskID: null })
      expect((yield* sessions.get(a.id)).mountedTaskID).toBeUndefined()
      expect((yield* tasks.get(next.id)).progress.total).toBe(0)
      expect(yield* todos.get(a.id)).toEqual([completed])
    }),
  )

  it.instance("metadata-only updates preserve externally edited brief and progress byte for byte", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const ctx = yield* InstanceState.context
      const task = yield* tasks.create({ title: "Original", description: "Old" })
      const brief = path.join(ctx.worktree, task.descriptionPath)
      const progress = path.join(ctx.worktree, progressRelativePath(task.id))
      writeFileSync(brief, "  edited brief\r\n")
      writeFileSync(progress, "  appended log\n\n")
      const updated = yield* tasks.update(task.id, { title: "Renamed", status: "in_progress" })
      expect(updated.description).toBe("  edited brief\r\n")
      expect(readFileSync(brief, "utf8")).toBe("  edited brief\r\n")
      expect(readFileSync(progress, "utf8")).toBe("  appended log\n\n")
    }),
  )

  test("updating status to archived clears mounts just like the archive endpoint", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const sessions = yield* Session.Service
      const task = yield* tasks.create({ title: "Retire" })
      const chat = yield* sessions.create({ title: "Mounted" })
      yield* tasks.mount({ sessionID: chat.id, taskID: task.id })
      yield* tasks.update(task.id, { status: "archived" })
      expect((yield* sessions.get(chat.id)).mountedTaskID).toBeUndefined()
      expect((yield* tasks.detail(task.id)).sessions).toEqual([])
    }).pipe(withTmpdirInstance(), Effect.provide(layer), Effect.scoped, Effect.runPromise),
  )

  test("a stale foreign session link cannot contribute to a local task brief or totals", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const sessions = yield* Session.Service
      const todos = yield* Todo.Service
      const task = yield* tasks.create({ title: "Local" })
      const foreign = yield* provideTmpdirInstance(() =>
        Effect.gen(function* () {
          const chat = yield* sessions.create({ title: "FOREIGN_SESSION" })
          yield* sessions.setMountedTask({ sessionID: chat.id, taskID: task.id })
          yield* todos.update({
            sessionID: chat.id,
            todos: [{ content: "FOREIGN_TODO", status: "pending", priority: "high" }],
          })
          return chat
        }),
      )
      expect(foreign.projectID).not.toBe(task.projectID)
      const detail = yield* tasks.detail(task.id)
      const brief = formatProjectTaskFullContext(detail)
      expect(brief).not.toMatch(/FOREIGN_SESSION|FOREIGN_TODO/)
      expect(detail.sessions).toEqual([])
      expect((yield* tasks.get(task.id)).progress.total).toBe(0)
      expect((yield* tasks.list())[0].sessionCount).toBe(0)
    }).pipe(withTmpdirInstance(), Effect.provide(layer), Effect.scoped, Effect.runPromise),
  )

  test("creation preserves existing prd.md and progress.md on a task ID collision", () =>
    Effect.gen(function* () {
      const tasks = yield* ProjectTask.Service
      const ctx = yield* InstanceState.context
      const id = ProjectTaskID.ascending()
      const brief = path.join(ctx.worktree, descriptionRelativePath(id))
      const progress = path.join(ctx.worktree, progressRelativePath(id))
      mkdirSync(path.dirname(brief), { recursive: true })
      writeFileSync(brief, "Existing brief")
      writeFileSync(progress, "Existing log")
      const ids = spyOn(ProjectTaskID, "ascending").mockReturnValueOnce(id)
      try {
        const created = yield* tasks.create({ title: "New", description: "New brief" })
        expect(created.description).toBe("Existing brief")
      } finally {
        ids.mockRestore()
      }
      expect([readFileSync(brief, "utf8"), readFileSync(progress, "utf8")]).toEqual(["Existing brief", "Existing log"])
    }).pipe(withTmpdirInstance(), Effect.provide(ProjectTask.defaultLayer), Effect.scoped, Effect.runPromise),
  )
})

describe("ProjectTask service reads", () => {
  it.instance("creates a progress record with an entry format for a new task", () =>
    Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      const service = yield* ProjectTask.Service
      const task = yield* service.create({ title: "New task", description: "Task brief" })
      const description = path.join(ctx.worktree, descriptionRelativePath(task.id))
      const progress = path.join(ctx.worktree, progressRelativePath(task.id))

      expect(existsSync(description)).toBe(true)
      expect(existsSync(progress)).toBe(true)
      const progressContent = readFileSync(progress, "utf8")
      expect(progressContent).toBe(INITIAL_PROGRESS_CONTENT)
      expect(progressContent).toMatch(/^<!--/)
      expect(progressContent).toContain("This file is append-only")
      expect(progressContent).toContain("current session ID")
      expect(progressContent).toContain("## Progress")
      expect(progressContent).toContain("## Relevant files")
      const detail = yield* service.detail(task.id)
      expect(detail.progressPath).toBe(progressRelativePath(task.id))
      expect(detail.progressContent).toBe(INITIAL_PROGRESS_CONTENT)
    }),
  )

  it.instance("saves progress to its own file without changing the description or todo summary", () =>
    Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      const service = yield* ProjectTask.Service
      const task = yield* service.create({ title: "Editable progress", description: "Original brief" })
      const content = "# Progress\n\nSaved from the editor.\n"
      const updated = yield* service.update(task.id, { progressContent: content })
      expect(updated.description).toBe("Original brief")
      expect(updated.progress).toEqual(task.progress)
      expect(readFileSync(path.join(ctx.worktree, progressRelativePath(task.id)), "utf8")).toBe(content)
      expect(readFileSync(path.join(ctx.worktree, descriptionRelativePath(task.id)), "utf8")).toBe("Original brief")
      expect((yield* service.detail(task.id)).progressContent).toBe(content)
      yield* service.update(task.id, { progressContent: "" })
      expect((yield* service.detail(task.id)).progressContent).toBe("")
      yield* service.update(task.id, { description: "Updated brief" })
      expect(readFileSync(path.join(ctx.worktree, progressRelativePath(task.id)), "utf8")).toBe("")
    }),
  )

  it.instance("reads legacy tasks with no progress file and creates it on save", () =>
    Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      const service = yield* ProjectTask.Service
      const task = yield* service.create({ title: "Legacy progress", description: "Brief" })
      const file = path.join(ctx.worktree, progressRelativePath(task.id))
      unlinkSync(file)
      expect((yield* service.detail(task.id)).progressContent).toBe("")
      expect(existsSync(file)).toBe(false)
      yield* service.update(task.id, { progressContent: "# First progress\n" })
      expect(readFileSync(file, "utf8")).toBe("# First progress\n")
    }),
  )

  it.instance("list does not migrate a legacy description until get explicitly hydrates it", () =>
    Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      const service = yield* ProjectTask.Service
      const id = ProjectTaskID.ascending()
      const relative = descriptionRelativePath(id)
      const absolute = path.join(ctx.worktree, relative)
      const now = Date.now()
      yield* ProjectTaskRepository.listRows({ projectID: ctx.project.id })
      Database.use((db) =>
        db
          .insert(ProjectTaskTable)
          .values({
            id,
            project_id: ctx.project.id,
            title: "Legacy description",
            description: "legacy body",
            description_path: null,
            status: "open",
            time_created: now,
            time_updated: now,
          })
          .run(),
      )

      const listed = yield* service.list()
      expect(listed[0]?.description).toBe("legacy body")
      expect(existsSync(absolute)).toBe(false)
      expect(
        Database.use((db) =>
          db
            .select({ path: ProjectTaskTable.description_path })
            .from(ProjectTaskTable)
            .where(eq(ProjectTaskTable.id, id))
            .get(),
        )?.path,
      ).toBeNull()

      const hydrated = yield* service.get(id)
      expect(hydrated.description).toBe("legacy body")
      expect(existsSync(absolute)).toBe(true)
    }),
  )
})
