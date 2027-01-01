import { sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { SessionTable } from "@/session/session.sql"
import type { MessageID, SessionID } from "@/session/schema"
import { Timestamps } from "@/storage/schema.sql"
import type {
  Assistant,
  AssistantEvent,
  AssistantID,
  AssistantWork,
  AssistantWorkID,
  Binding,
  Settings,
} from "./schema"

const session = () =>
  text()
    .$type<SessionID>()
    .references(() => SessionTable.id, { onDelete: "set null" })
export const AssistantTable = sqliteTable(
  "assistant",
  {
    id: text().$type<AssistantID>().primaryKey(),
    name: text().notNull(),
    avatar: text({ mode: "json" }).$type<Assistant["avatar"]>(),
    is_primary: integer({ mode: "boolean" }).notNull(),
    directory: text().notNull(),
    brain: text({ mode: "json" }).$type<Binding>(),
    work: text({ mode: "json" }).$type<Binding>(),
    standing_instructions: text().notNull(),
    settings: text({ mode: "json" }).$type<Settings>().notNull(),
    current_session_id: session(),
    generation: integer().notNull().default(0),
    archived_at: integer(),
    ...Timestamps,
  },
  (t) => [
    uniqueIndex("assistant_primary_idx")
      .on(t.is_primary)
      .where(sql`${t.is_primary} = 1 and ${t.archived_at} is null`),
    index("assistant_current_session_id_idx").on(t.current_session_id),
  ],
)

const assistant = () =>
  text()
    .$type<AssistantID>()
    .notNull()
    .references(() => AssistantTable.id, { onDelete: "cascade" })
export const AssistantSessionTable = sqliteTable(
  "assistant_session",
  {
    id: text().primaryKey(),
    assistant_id: assistant(),
    session_id: session(),
    generation: integer().notNull(),
    binding: text({ mode: "json" }).$type<Binding>().notNull(),
    start_reason: text().notNull(),
    end_reason: text(),
    time_started: integer().notNull(),
    time_ended: integer(),
  },
  (t) => [uniqueIndex("assistant_session_generation_idx").on(t.assistant_id, t.generation)],
)

export const AssistantEventTable = sqliteTable(
  "assistant_event",
  {
    id: text().primaryKey(),
    assistant_id: assistant(),
    seq: integer().notNull(),
    kind: text().$type<AssistantEvent["kind"]>().notNull(),
    session_id: text().$type<SessionID>(),
    message_id: text().$type<MessageID>(),
    data: text({ mode: "json" }).$type<AssistantEvent["data"]>().notNull(),
    time_created: integer().notNull(),
  },
  (t) => [uniqueIndex("assistant_event_seq_idx").on(t.assistant_id, t.seq)],
)

export const AssistantWorkTable = sqliteTable(
  "assistant_work",
  {
    id: text().$type<AssistantWorkID>().primaryKey(),
    assistant_id: assistant(),
    kind: text().$type<AssistantWork["kind"]>().notNull(),
    directory: text().notNull(),
    session_id: session(),
    task: text().notNull(),
    status: text().$type<AssistantWork["status"]>().notNull(),
    source: text().$type<AssistantWork["source"]>().notNull(),
    source_session_id: session(),
    idempotency_key: text(),
    result: text(),
    error: text(),
    ...Timestamps,
  },
  (t) => [
    uniqueIndex("assistant_work_idempotency_key_idx").on(t.idempotency_key),
    index("assistant_work_assistant_id_idx").on(t.assistant_id),
  ],
)
