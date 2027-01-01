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
      const permissions: PermissionRequest[] = (state.permission[id] ?? []).filter(
        (item) => !automatic(item, directory),
      )
      const questions: QuestionRequest[] = state.question[id] ?? []
      const permission = permissions.at(0)
      const question = questions.at(0)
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
          permissions,
          questions,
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
function samePermissionContent(a: PermissionRequest | undefined, b: PermissionRequest | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.id !== b.id || a.permission !== b.permission || a.patterns.length !== b.patterns.length) return false
  if (a.patterns.some((p, idx) => p !== b.patterns[idx])) return false
  return JSON.stringify(a.metadata ?? null) === JSON.stringify(b.metadata ?? null)
}

function sameQuestionContent(a: QuestionRequest | undefined, b: QuestionRequest | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.id !== b.id || a.questions.length !== b.questions.length) return false
  return a.questions.every((q, idx) => {
    const other = b.questions[idx]
    if (!other) return false
    if (
      q.question !== other.question ||
      Boolean(q.multiple) !== Boolean(other.multiple) ||
      (q as typeof q & { custom?: boolean }).custom !== (other as typeof other & { custom?: boolean }).custom
    ) {
      return false
    }
    const optsA = q.options ?? []
    const optsB = other.options ?? []
    if (optsA.length !== optsB.length) return false
    return optsA.every((opt, oIdx) => opt.label === optsB[oIdx]?.label && (opt.description ?? "") === (optsB[oIdx]?.description ?? ""))
  })
}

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
      x.permissions.length !== y.permissions.length ||
      x.questions.length !== y.questions.length ||
      x.permissions.some((item, idx) => !samePermissionContent(item, y.permissions[idx])) ||
      x.questions.some((item, idx) => !sameQuestionContent(item, y.questions[idx]))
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

/** Extracts all pending requests from active sessions (permissions and questions). */
export function activityRequests(sessions: readonly ActivitySession[]): IslandRequestItem[] {
  const items: IslandRequestItem[] = []
  for (const session of sessions) {
    for (const permission of session.permissions) {
      items.push({
        key: `${session.key}:permission:${permission.id}`,
        kind: "permission",
        requestID: permission.id,
        session,
        permission,
      })
    }
    for (const question of session.questions) {
      items.push({
        key: `${session.key}:question:${question.id}`,
        kind: "question",
        requestID: question.id,
        session,
        question,
      })
    }
  }
  return items
}

/**
 * Preserves FIFO arrival order so newly arriving permissions and questions queue
 * behind the currently viewed request instead of displacing it.
 */
export function orderRequestQueue(
  prevOrder: readonly string[],
  incoming: readonly IslandRequestItem[],
): IslandRequestItem[] {
  if (incoming.length === 0) return []
  const byKey = new Map<string, IslandRequestItem>()
  for (const item of incoming) {
    if (!byKey.has(item.key)) byKey.set(item.key, item)
  }
  const ordered: IslandRequestItem[] = []
  const seen = new Set<string>()
  for (const key of prevOrder) {
    const item = byKey.get(key)
    if (!item || seen.has(key)) continue
    seen.add(key)
    ordered.push(item)
  }
  for (const item of byKey.values()) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    ordered.push(item)
  }
  return ordered
}

/** Moves an explicitly user-selected request key to the front of the queue. */
export function promoteRequestInQueue(order: readonly string[], targetKey: string): string[] {
  const idx = order.indexOf(targetKey)
  if (idx <= 0) return [...order]
  return [targetKey, ...order.slice(0, idx), ...order.slice(idx + 1)]
}

/** Structural equality for a single request item so unrelated session updates do not propagate into the active card. */
export function sameIslandRequestItem(
  a: IslandRequestItem | undefined,
  b: IslandRequestItem | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.key !== b.key ||
    a.kind !== b.kind ||
    a.requestID !== b.requestID ||
    a.session.key !== b.session.key ||
    a.session.title !== b.session.title ||
    a.session.directory !== b.session.directory
  ) {
    return false
  }
  if (a.kind === "permission" && b.kind === "permission") {
    return samePermissionContent(a.permission, b.permission)
  }
  if (a.kind === "question" && b.kind === "question") {
    return sameQuestionContent(a.question, b.question)
  }
  return false
}

export function sameIslandRequests(
  a: readonly IslandRequestItem[],
  b: readonly IslandRequestItem[],
): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!sameIslandRequestItem(a[i], b[i])) return false
  }
  return true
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
