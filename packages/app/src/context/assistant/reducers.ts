import type { Assistant, AssistantBusEvent, AssistantEvent, AssistantWork } from "./api"

export const isPastAssistantSession = (assistant: Assistant, sessionID: string) =>
  !!assistant.brain && assistant.currentSessionID !== sessionID

export function updateAssistants(list: Assistant[], event: AssistantBusEvent): Assistant[] {
  if (event.type === "assistant.deleted") return list.filter((item) => item.id !== event.properties.id)
  if (event.type !== "assistant.updated") return list
  const next = event.properties.assistant
  const previous = list.find((item) => item.id === next.id)
  if (previous && previous.time.updated > next.time.updated) return list
  return [...list.filter((item) => item.id !== next.id), next].sort(
    (a, b) => Number(b.primary) - Number(a.primary) || a.time.created - b.time.created || a.id.localeCompare(b.id),
  )
}

export function mergeTimeline(current: AssistantEvent[], incoming: AssistantEvent[]) {
  return [...new Map([...current, ...incoming].map((event) => [event.seq, event])).values()].sort((a, b) => a.seq - b.seq)
}

export function mergeWork(current: AssistantWork[], incoming: AssistantWork[]) {
  const result = new Map(current.map((work) => [work.id, work]))
  for (const work of incoming) {
    if ((result.get(work.id)?.time.updated ?? -Infinity) <= work.time.updated) result.set(work.id, work)
  }
  return [...result.values()].sort((a, b) => b.time.created - a.time.created || b.id.localeCompare(a.id))
}
