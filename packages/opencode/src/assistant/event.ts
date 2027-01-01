import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Schema } from "effect"
import { Assistant, AssistantEvent, AssistantID, AssistantWork } from "./schema"

export const Event = {
  Updated: BusEvent.define("assistant.updated", Schema.Struct({ assistant: Assistant })),
  Deleted: BusEvent.define("assistant.deleted", Schema.Struct({ id: AssistantID })),
  Timeline: BusEvent.define("assistant.event", Schema.Struct({ assistantID: AssistantID, event: AssistantEvent })),
  WorkUpdated: BusEvent.define("assistant.work.updated", Schema.Struct({ work: AssistantWork })),
}

export function publish<P>(event: { type: string; properties: { Type: P } }, properties: P) {
  GlobalBus.emit("event", { payload: { type: event.type, properties } })
}
