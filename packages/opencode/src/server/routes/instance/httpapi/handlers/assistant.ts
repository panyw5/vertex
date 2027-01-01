import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { AssistantService, type AssistantError } from "@/assistant/service"
import { InstanceHttpApi } from "../api"

const transport = <A>(effect: Effect.Effect<A, AssistantError>) =>
  effect.pipe(
    Effect.mapError((error) => {
      if (error.code === 404) return new HttpApiError.NotFound()
      if (error.code === 409) return new HttpApiError.Conflict()
      return new HttpApiError.BadRequest()
    }),
  )

export const assistantHandlers = HttpApiBuilder.group(InstanceHttpApi, "assistant", (handlers) =>
  Effect.gen(function* () {
    const service = yield* AssistantService.Service
    return handlers
      .handle("list", () => service.list())
      .handle("create", ({ payload }) => transport(service.create(payload)))
      .handle("get", ({ params }) => transport(service.get(params.id)))
      .handle("update", ({ params, payload }) => transport(service.update(params.id, payload)))
      .handle("remove", ({ params }) => transport(service.remove(params.id)))
      .handle("timeline", ({ params, query }) => transport(service.timeline(params.id, query.before, query.limit)))
      .handle("session", ({ params }) => transport(service.session(params.id)))
      .handle("sessions", ({ params }) => transport(service.sessions(params.id)))
      .handle("activate", ({ params }) => transport(service.activate(params.id, params.sessionID)))
      .handle("prompt", ({ params, payload }) => transport(service.prompt(params.id, payload.parts)))
      .handle("stop", ({ params }) => transport(service.stop(params.id)))
      .handle("rotate", ({ params, payload }) => transport(service.rotate(params.id, payload.reason)))
      .handle("memory", ({ params }) => transport(service.memory(params.id)))
      .handle("readMemory", ({ params, query }) => transport(service.read(params.id, query.path)))
      .handle("writeMemory", ({ params, payload }) =>
        transport(service.write(params.id, payload.path, payload.content)),
      )
      .handle("deleteMemory", ({ params, query }) => transport(service.deleteFile(params.id, query.path)))
      .handle("work", ({ params }) => transport(service.work(params.id)))
      .handle("confirm", ({ params }) => transport(service.confirm(params.id, params.workID)))
      .handle("cancel", ({ params }) => transport(service.cancel(params.id, params.workID)))
      .handle("delegate", ({ params, payload }) => transport(service.delegate(params.id, payload)))
  }),
)
