import { Effect } from "effect"
import type { BackgroundJob } from "@/background/job"
import type { SessionStatus } from "@/session/status"
import type { Session } from "@/session/session"
import type { SessionID } from "@/session/schema"
import type { TaskPromptOps } from "./task"

export const interruptSession = Effect.fn("Tool.interruptSession")(function* (input: {
  id: SessionID
  statuses: SessionStatus.Interface
  background: BackgroundJob.Interface
  cancel?: TaskPromptOps["cancel"]
  missingOps: string
  onCancel: Effect.Effect<void>
  onState: (
    stage: "resolved local execution" | "verified execution",
    state: {
      status: string
      jobStatus?: string
    },
  ) => Effect.Effect<void>
}) {
  const { id, statuses, background } = input
  const live = yield* statuses.get(id)
  const job = yield* background.get(id)
  yield* input.onState("resolved local execution", { status: live.type, jobStatus: job?.status })
  if (live.type === "idle" && job?.status !== "running") return false
  if (!input.cancel) return yield* Effect.fail(new Error(input.missingOps))
  yield* input.onCancel
  yield* input.cancel(id)
  // Cancellation must finish cleanup before another prompt can start.
  if (job?.status === "running") yield* background.wait({ id })
  const after = yield* statuses.get(id)
  const remaining = yield* background.get(id)
  yield* input.onState("verified execution", { status: after.type, jobStatus: remaining?.status })
  if (after.type !== "idle" || remaining?.status === "running") {
    return yield* Effect.fail(
      new Error("The task is still running; interruption could not be confirmed. Do not resume it yet."),
    )
  }
  return true
})

export const isDescendant = Effect.fn("Tool.isSessionDescendant")(function* (
  sessions: Session.Interface,
  parentID: SessionID,
  task: Session.Info,
) {
  const visited = new Set<SessionID>([task.id])
  let current = task
  while (current.parentID) {
    if (current.parentID === parentID) return true
    if (visited.has(current.parentID)) return false
    visited.add(current.parentID)
    current = yield* sessions.get(current.parentID)
  }
  return false
})
