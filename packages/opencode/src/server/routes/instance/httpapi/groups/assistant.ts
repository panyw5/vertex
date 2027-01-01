import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint as Endpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import {
  Assistant,
  AssistantEvent,
  AssistantID,
  AssistantWork,
  AssistantWorkID,
  CreateInput,
  DelegateInput,
  MemoryFile,
  MemoryListing,
  UpdateInput,
} from "@/assistant/schema"
import { PromptInput } from "@/session/prompt"
import { MessageID, SessionID } from "@/session/schema"
import { Authorization } from "../middleware/authorization"

const root = "/assistant"
const byID = `${root}/:id` as const
const params = { id: AssistantID }
const workParams = { ...params, workID: AssistantWorkID }
const fileQuery = { path: Schema.String }
const error = [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict] as const
const operation = (id: string) => OpenApi.annotations({ identifier: `assistant.${id}` })

export const AssistantApi = HttpApi.make("assistant").add(
  HttpApiGroup.make("assistant")
    .add(
      Endpoint.get("list", root, { success: Schema.Array(Assistant) }).annotateMerge(operation("list")),
      Endpoint.post("create", root, { payload: CreateInput, success: Assistant, error }).annotateMerge(
        operation("create"),
      ),
      Endpoint.get("get", byID, { params, success: Assistant, error }).annotateMerge(operation("get")),
      Endpoint.patch("update", byID, { params, payload: UpdateInput, success: Assistant, error }).annotateMerge(
        operation("update"),
      ),
      Endpoint.delete("remove", byID, { params, success: Schema.Boolean, error }).annotateMerge(operation("remove")),
      Endpoint.get("timeline", `${byID}/timeline`, {
        params,
        error,
        query: {
          before: Schema.optional(Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0))),
          limit: Schema.optional(
            Schema.NumberFromString.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
          ),
        },
        success: Schema.Struct({ events: Schema.Array(AssistantEvent), more: Schema.Boolean }),
      }).annotateMerge(operation("timeline")),
      Endpoint.post("session", `${byID}/session`, {
        params,
        error,
        success: Schema.Struct({ sessionID: SessionID, directory: Schema.String }),
      }).annotateMerge(operation("session")),
      Endpoint.get("sessions", `${byID}/sessions`, {
        params,
        error,
        success: Schema.Array(Schema.Struct({
          sessionID: SessionID,
          generation: Schema.Number,
          startReason: Schema.String,
          endReason: Schema.optional(Schema.String),
          timeStarted: Schema.Number,
          timeUpdated: Schema.Number,
          timeEnded: Schema.optional(Schema.Number),
          current: Schema.Boolean,
          title: Schema.String,
          preview: Schema.optional(Schema.String),
        })),
      }).annotateMerge(operation("sessions")),
      Endpoint.post("activate", `${byID}/sessions/:sessionID/activate`, {
        params: { ...params, sessionID: SessionID },
        error,
        success: Assistant,
      }).annotateMerge(operation("activate")),
      Endpoint.post("prompt", `${byID}/prompt`, {
        params,
        error,
        payload: Schema.Struct({ parts: PromptInput.fields.parts }),
        success: Schema.Struct({ sessionID: SessionID, messageID: MessageID }),
      }).annotateMerge(operation("prompt")),
      Endpoint.post("stop", `${byID}/stop`, { params, error, success: Schema.Boolean }).annotateMerge(
        operation("stop"),
      ),
      Endpoint.post("rotate", `${byID}/rotate`, {
        params,
        error,
        payload: Schema.Struct({ reason: Schema.optional(Schema.String) }),
        success: Assistant,
      }).annotateMerge(operation("rotate")),
      Endpoint.get("memory", `${byID}/memory`, { params, error, success: MemoryListing }).annotateMerge(
        operation("memory"),
      ),
      Endpoint.get("readMemory", `${byID}/memory/file`, {
        params,
        query: fileQuery,
        error,
        success: MemoryFile,
      }).annotateMerge(operation("readMemory")),
      Endpoint.put("writeMemory", `${byID}/memory/file`, {
        params,
        payload: MemoryFile,
        error,
        success: MemoryFile,
      }).annotateMerge(operation("writeMemory")),
      Endpoint.delete("deleteMemory", `${byID}/memory/file`, {
        params,
        query: fileQuery,
        error,
        success: Schema.Boolean,
      }).annotateMerge(operation("deleteMemory")),
      Endpoint.get("work", `${byID}/work`, { params, error, success: Schema.Array(AssistantWork) }).annotateMerge(
        operation("work"),
      ),
      Endpoint.post("confirm", `${byID}/work/:workID/confirm`, {
        params: workParams,
        error,
        success: AssistantWork,
      }).annotateMerge(operation("confirm")),
      Endpoint.post("cancel", `${byID}/work/:workID/cancel`, {
        params: workParams,
        error,
        success: AssistantWork,
      }).annotateMerge(operation("cancel")),
      Endpoint.post("delegate", `${byID}/delegate`, {
        params,
        payload: DelegateInput,
        error,
        success: AssistantWork,
      }).annotateMerge(operation("delegate")),
    )
    .middleware(Authorization),
)
