import { Database, and, asc, desc, eq, isNull, lt, sql } from "@/storage/db"
import { ulid } from "ulid"
import type { SessionID } from "@/session/schema"
import {
  AssistantTable as A,
  AssistantSessionTable as S,
  AssistantEventTable as E,
  AssistantWorkTable as W,
} from "./assistant.sql"
import type { Assistant, AssistantEvent, AssistantID, AssistantWork, AssistantWorkID } from "./schema"

export const list = () =>
  Database.use((db) =>
    db.select().from(A).where(isNull(A.archived_at)).orderBy(desc(A.is_primary), asc(A.time_created)).all(),
  )
export const get = (id: AssistantID) =>
  Database.use((db) =>
    db
      .select()
      .from(A)
      .where(and(eq(A.id, id), isNull(A.archived_at)))
      .get(),
  )
export const bySession = (id: string) =>
  Database.use((db) =>
    db
      .select()
      .from(A)
      .where(and(eq(A.current_session_id, sql`${id}`), isNull(A.archived_at)))
      .get(),
  )
export const create = (row: typeof A.$inferInsert) => Database.use((db) => db.insert(A).values(row).returning().get())
export const update = (id: AssistantID, data: Partial<typeof A.$inferInsert>) =>
  Database.use((db) =>
    db
      .update(A)
      .set({ ...data, time_updated: Date.now() })
      .where(eq(A.id, id))
      .returning()
      .get(),
  )
export function begin(
  row: typeof A.$inferSelect,
  sessionID: SessionID,
  binding: NonNullable<typeof row.brain>,
  reason: string,
) {
  return Database.transaction((db) => {
    const now = Date.now()
    const generation = row.generation + 1
    db.insert(S)
      .values({
        id: ulid(),
        assistant_id: row.id,
        session_id: sessionID,
        generation,
        binding,
        start_reason: reason,
        time_started: now,
      })
      .run()
    return db
      .update(A)
      .set({ current_session_id: sessionID, generation, time_updated: now })
      .where(eq(A.id, row.id))
      .returning()
      .get()
  })
}
export function end(row: typeof A.$inferSelect, reason: string) {
  return Database.transaction((db) => {
    const now = Date.now()
    db.update(S)
      .set({ end_reason: reason, time_ended: now })
      .where(and(eq(S.assistant_id, row.id), eq(S.generation, row.generation), isNull(S.time_ended)))
      .run()
    return db.update(A).set({ current_session_id: null, time_updated: now }).where(eq(A.id, row.id)).returning().get()
  })
}

export function info(row: typeof A.$inferSelect, status: Assistant["status"]): Assistant {
  return {
    id: row.id,
    name: row.name,
    avatar: row.avatar ?? undefined,
    primary: row.is_primary,
    directory: row.directory,
    brain: row.brain ?? undefined,
    work: row.work ?? undefined,
    standingInstructions: row.standing_instructions,
    settings: row.settings,
    currentSessionID: row.current_session_id ?? undefined,
    generation: row.generation,
    status,
    time: { created: row.time_created, updated: row.time_updated },
  }
}

function event(row: typeof E.$inferSelect): AssistantEvent {
  return {
    id: row.id,
    assistantID: row.assistant_id,
    seq: row.seq,
    kind: row.kind,
    data: row.data,
    sessionID: row.session_id ?? undefined,
    messageID: row.message_id ?? undefined,
    time: { created: row.time_created },
  }
}
export function append(input: Omit<AssistantEvent, "id" | "seq" | "time">) {
  return Database.use((db) =>
    event(
      db
        .insert(E)
        .values({
          id: ulid(),
          assistant_id: input.assistantID,
          kind: input.kind,
          data: input.data,
          seq: sql`(select coalesce(max(${E.seq}), 0) + 1 from ${E} where ${E.assistant_id} = ${input.assistantID})`,
          session_id: input.sessionID,
          message_id: input.messageID,
          time_created: Date.now(),
        })
        .returning()
        .get(),
    ),
  )
}
export function timeline(id: AssistantID, before?: number, limit = 50) {
  const rows = Database.use((db) =>
    db
      .select()
      .from(E)
      .where(and(eq(E.assistant_id, id), before === undefined ? undefined : lt(E.seq, before)))
      .orderBy(desc(E.seq))
      .limit(limit + 1)
      .all(),
  )
  return { events: rows.slice(0, limit).reverse().map(event), more: rows.length > limit }
}

function work(row: typeof W.$inferSelect): AssistantWork {
  return {
    id: row.id,
    assistantID: row.assistant_id,
    kind: row.kind,
    directory: row.directory,
    task: row.task,
    status: row.status,
    source: row.source,
    sessionID: row.session_id ?? undefined,
    sourceSessionID: row.source_session_id ?? undefined,
    idempotencyKey: row.idempotency_key ?? undefined,
    result: row.result ?? undefined,
    error: row.error ?? undefined,
    time: { created: row.time_created, updated: row.time_updated },
  }
}
export const listWork = (id: AssistantID) =>
  Database.use((db) =>
    db.select().from(W).where(eq(W.assistant_id, id)).orderBy(asc(W.time_created), asc(W.id)).all().map(work),
  )
export const getWork = (id: AssistantID, wid: AssistantWorkID) =>
  Database.use((db) => {
    const row = db
      .select()
      .from(W)
      .where(and(eq(W.id, wid), eq(W.assistant_id, id)))
      .get()
    return row && work(row)
  })
export const createWork = (row: typeof W.$inferInsert) =>
  Database.use((db) => work(db.insert(W).values(row).returning().get()))
export const setWork = (item: AssistantWork, data: Partial<typeof W.$inferInsert>) =>
  Database.use((db) => {
    const row = db
      .update(W)
      .set({ ...data, time_updated: Date.now() })
      .where(and(eq(W.id, item.id), eq(W.status, item.status)))
      .returning()
      .get()
    return row && work(row)
  })
