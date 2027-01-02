import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/unstable/http"

const log = EffectLogger.create({ service: "httpapi.reply-origin" })

/** Records which client answered a permission or question request. */
export const logReplyOrigin = (endpoint: string, requestID: { toString(): string }, decision: string) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const header = (name: string) => request.headers[name] ?? ""
    yield* log.info("interactive reply received", {
      endpoint,
      requestID: String(requestID),
      decision,
      remote: address(request.remoteAddress),
      userAgent: header("user-agent").slice(0, 160),
      origin: header("origin"),
      referer: header("referer").slice(0, 160),
    })
  }).pipe(Effect.catchCause(() => Effect.void))

function address(value: unknown) {
  return typeof value === "object" && value && "value" in value ? String((value as { value: unknown }).value) : String(value ?? "")
}
