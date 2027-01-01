import { Schema } from "effect"
import { AssistantID } from "@/assistant/schema"

const isAssistantID = Schema.is(AssistantID)
const prefix = "assistant:"

export function parseAssistantMention(name: string): AssistantID | undefined {
  if (!name.startsWith(prefix)) return
  const id = name.slice(prefix.length)
  if (isAssistantID(id)) return id
}

export function buildAssistantMentionGuidance(names: readonly string[]): string {
  const ids = [...new Set(names.map(parseAssistantMention).filter((id) => id !== undefined))]
  if (!ids.length) return ""
  return [
    "Assistant mentions request delegation, not consultation or a subagent task. Delegate the requested work rather than performing it yourself.",
    ...ids.map((id) =>
      `Call assistant_delegate with assistant=${JSON.stringify(id)}, the requested task, and directory if the user specified one.`,
    ),
    "If work is waiting for confirmation, tell the user to confirm it on the assistant page; do not claim it has run.",
  ].join("\n")
}
