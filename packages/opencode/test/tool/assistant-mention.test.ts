import { describe, expect, test } from "bun:test"
import { buildAssistantMentionGuidance, parseAssistantMention } from "../../src/tool/assistant-mention"

const id = "ast_01ARZ3NDEKTSV4RRFFQ69G5FAV"
const mention = `assistant:${id}`

describe("assistant mentions", () => {
  test("accepts only a namespaced assistant ID", () => {
    expect(parseAssistantMention(mention)).toBe(id)
    for (const name of [id, "codex", "assistant:Vertex IT Assistant", mention + "\n", mention.toLowerCase()]) {
      expect(parseAssistantMention(name)).toBeUndefined()
    }
  })

  test("builds one exact delegation instruction per selected assistant", () => {
    const other = `${mention.slice(0, -1)}W`
    const guidance = buildAssistantMentionGuidance([mention, "codex", other, mention])
    expect(guidance.match(/Call assistant_delegate/g)).toHaveLength(2)
    expect(guidance).toContain(`assistant="${id}"`)
    expect(guidance).toContain(`assistant="${other.slice("assistant:".length)}"`)
    expect(guidance).toContain("waiting for confirmation")
    expect(buildAssistantMentionGuidance(["codex", id])).toBe("")
  })
})
