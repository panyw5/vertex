import { expect, test } from "bun:test"
import { ulid } from "ulid"
import { Database, eq } from "@/storage/db"
import { AssistantTable } from "@/assistant/assistant.sql"
import { AssistantID, defaults } from "@/assistant/schema"
import * as repository from "@/assistant/repository"

test("only one active primary; monotonic per-assistant timeline cursors", () => {
  const first = AssistantID.make(`ast_${ulid()}`)
  const second = AssistantID.make(`ast_${ulid()}`)
  const insert = (id: AssistantID) =>
    repository.create({
      id,
      name: "Test",
      directory: "/test",
      is_primary: true,
      standing_instructions: "",
      settings: defaults,
    })
  try {
    insert(first)
    expect(() => insert(second)).toThrow()
    for (let i = 0; i < 4; i++)
      expect(repository.append({ assistantID: first, kind: "notice", data: {} }).seq).toBe(i + 1)
    const latest = repository.timeline(first, undefined, 2)
    expect(latest.events.map((e) => e.seq)).toEqual([3, 4])
    expect(latest.more).toBe(true)
    expect(repository.timeline(first, 3, 2).events.map((e) => e.seq)).toEqual([1, 2])
    repository.update(first, { archived_at: Date.now() })
    expect(insert(second).id).toBe(second)
    expect(repository.append({ assistantID: second, kind: "notice", data: {} }).seq).toBe(1)
  } finally {
    Database.use((db) => {
      for (const id of [first, second]) db.delete(AssistantTable).where(eq(AssistantTable.id, id)).run()
    })
  }
})
