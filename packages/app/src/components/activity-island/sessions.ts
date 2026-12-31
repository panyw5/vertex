import type { PermissionRequest, QuestionRequest } from "@opencode-ai/sdk/v2/client"
import type { State } from "@/context/global-sync/types"

type Source = Pick<State, "permission" | "question" | "session_status"> & {
  session: Pick<State["session"][number], "id" | "title" | "time" | "parentID" | "external">[]
}

export function activitySessions(
  sources: { scope: string; directory: string; state: Source }[],
  automatic: (request: PermissionRequest, directory: string) => boolean,
) {
  const rows = sources.flatMap(({ scope, directory, state }) => {
    const ids = new Set([
      ...Object.keys(state.session_status),
      ...Object.keys(state.permission),
      ...Object.keys(state.question),
    ])
    return Array.from(ids).flatMap((id) => {
      const status = state.session_status[id]?.type
      const permission: PermissionRequest | undefined = state.permission[id]?.find(
        (item) => !automatic(item, directory),
      )
      const question: QuestionRequest | undefined = state.question[id]?.at(0)
      const request = permission ?? question
      if (!request && status !== "busy" && status !== "retry") return []
      const session = state.session.find((item) => item.id === id)
      // Exclude archived sessions, subagents (parentID), and agent-initiated external ACP delegations (external).
      if (session?.time.archived || session?.parentID || session?.external) return []
      return [
        {
          key: JSON.stringify([scope, id]),
          directory,
          id,
          title: session?.title || id,
          status,
          permission,
          question,
          requestID: request?.id,
          updated: session?.time.updated ?? 0,
        },
      ]
    })
  })
  return rows.sort((a, b) => Number(!!b.requestID) - Number(!!a.requestID) || b.updated - a.updated)
}

export type ActivitySession = ReturnType<typeof activitySessions>[number]

/** Structural equality for ActivitySession lists so streaming updates with unchanged visible fields do not re-render. */
export function sameActivitySessions(a: readonly ActivitySession[], b: readonly ActivitySession[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!
    const y = b[i]!
    if (
      x.key !== y.key ||
      x.directory !== y.directory ||
      x.id !== y.id ||
      x.title !== y.title ||
      x.status !== y.status ||
      x.requestID !== y.requestID ||
      x.permission?.id !== y.permission?.id ||
      x.question?.id !== y.question?.id
    ) {
      return false
    }
  }
  return true
}

export type IslandRequestItem =
  | {
      key: string
      kind: "permission"
      requestID: string
      session: ActivitySession
      permission: PermissionRequest
    }
  | {
      key: string
      kind: "question"
      requestID: string
      session: ActivitySession
      question: QuestionRequest
    }

/** Extracts ordered pending requests from active sessions (permissions before questions per session). */
export function activityRequests(sessions: readonly ActivitySession[]): IslandRequestItem[] {
  const items: IslandRequestItem[] = []
  for (const session of sessions) {
    if (session.permission) {
      items.push({
        key: `${session.key}:permission:${session.permission.id}`,
        kind: "permission",
        requestID: session.permission.id,
        session,
        permission: session.permission,
      })
    } else if (session.question) {
      items.push({
        key: `${session.key}:question:${session.question.id}`,
        kind: "question",
        requestID: session.question.id,
        session,
        question: session.question,
      })
    }
  }
  return items
}

export const HOVER_DWELL_MS = 120
export const HOVER_MAX_SPEED_PX_MS = 1.2
export const HOVER_STILL_MS = 50
export const HOVER_RETRY_MS = 40
export const HOVER_LEAVE_GRACE_MS = 400
export const REQUEST_HOLD_MS = 600
export const NOTE_DURATION_MS = 1100

/** Tracks pointer velocity with exponential smoothing to filter pass-through sweeps (Kettu-style). */
export class PointerVelocity {
  private lastPoint?: { x: number; y: number }
  private lastTime = 0
  private speed = 0

  record(x: number, y: number, now: number) {
    if (this.lastPoint && now > this.lastTime) {
      const dist = Math.hypot(x - this.lastPoint.x, y - this.lastPoint.y)
      const instant = dist / (now - this.lastTime)
      this.speed = 0.6 * instant + 0.4 * this.speed
    }
    this.lastPoint = { x, y }
    this.lastTime = now
  }

  isSlowOrStill(now: number) {
    if (!this.lastPoint) return true
    if (now - this.lastTime > HOVER_STILL_MS) return true
    return this.speed < HOVER_MAX_SPEED_PX_MS
  }

  reset() {
    this.lastPoint = undefined
    this.lastTime = 0
    this.speed = 0
  }
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`
}
