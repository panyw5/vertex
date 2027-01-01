import { Database, and, asc, desc, eq, isNull, lt, sql } from "@/storage/db"
import { ulid } from "ulid"
import type { SessionID } from "@/session/schema"
import { MessageTable as M, PartTable as P, SessionTable } from "@/session/session.sql"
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
export const getBrainSession = (id: AssistantID, sessionID: SessionID) =>
  Database.use((db) => db.select().from(S).where(and(eq(S.assistant_id, id), eq(S.session_id, sessionID))).get())

export function listBrainSessions(row: typeof A.$inferSelect) {
  return Database.use((db) => db
    .select({
      sessionID: SessionTable.id,
      generation: S.generation,
      startReason: S.start_reason,
      endReason: S.end_reason,
      timeStarted: S.time_started,
      timeUpdated: SessionTable.time_updated,
      timeEnded: S.time_ended,
      title: SessionTable.title,
      preview: sql<string | null>`(
        select substr(json_extract(${P.data}, '$.text'), 1, 160)
        from ${M} join ${P} on ${P.message_id} = ${M.id}
        where ${M.session_id} = ${S.session_id} and json_extract(${M.data}, '$.role') = 'user'
          and json_extract(${P.data}, '$.type') = 'text'
          and not coalesce(json_extract(${P.data}, '$.synthetic'), 0)
          and not coalesce(json_extract(${P.data}, '$.ignored'), 0)
          and trim(json_extract(${P.data}, '$.text')) != ''
          and json_extract(${P.data}, '$.text') not like '[Assistant handoff]%'
        order by ${M.time_created}, ${M.id}, ${P.id} limit 1
      )`,
    })
    .from(S)
    .innerJoin(SessionTable, eq(SessionTable.id, S.session_id))
    .where(eq(S.assistant_id, row.id))
    .orderBy(desc(S.generation))
    .all()
    .map(({ endReason, timeEnded, preview, ...item }) => ({
      ...item,
      current: item.sessionID === row.current_session_id,
      endReason: endReason ?? undefined,
      timeEnded: timeEnded ?? undefined,
      preview: preview?.trim() || undefined,
    })),
  )
}

export function activate(row: typeof A.$inferSelect, target: typeof S.$inferSelect, sessionID: SessionID) {
  return Database.transaction((db) => {
    const now = Date.now()
    if (row.current_session_id) {
      db.update(S)
        .set({ end_reason: "switched", time_ended: now })
        .where(and(eq(S.assistant_id, row.id), eq(S.session_id, row.current_session_id), isNull(S.time_ended)))
        .run()
    }
    db.update(S).set({ end_reason: null, time_ended: null }).where(eq(S.id, target.id)).run()
    return db.update(A)
      .set({ current_session_id: sessionID, generation: target.generation, time_updated: now })
      .where(eq(A.id, row.id))
      .returning()
      .get()
  })
}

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
    // The active generation can move backwards; new generations still advance past all history.
    const latest = db.select({ generation: S.generation }).from(S).where(eq(S.assistant_id, row.id))
      .orderBy(desc(S.generation)).limit(1).get()
    const generation = (latest?.generation ?? row.generation) + 1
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
