import { Effect } from "effect"
import * as EffectLogger from "@opencode-ai/core/effect/logger"
import { Provider } from "@/provider/provider"
import type { ModelID, ProviderID } from "@/provider/schema"

const log = EffectLogger.create({ service: "tool.session_model" })

export type ResolvedOpenCodeModel = {
  providerID: ProviderID
  modelID: ModelID
  variant?: string
}

export const resolveOpenCodeModel = Effect.fn("SessionModel.resolve")(function* (input: {
  provider: Provider.Interface
  model?: string
  variant?: string
  fallback?: { providerID: ProviderID; modelID: ModelID; variant?: string }
  allowDefaultFallback?: boolean
  validateFallback?: boolean
}): Effect.fn.Return<ResolvedOpenCodeModel | undefined, Error> {
  const rawModel = input.model?.trim()
  const rawVariant = input.variant?.trim()
  if (input.model !== undefined && !rawModel) {
    return yield* Effect.fail(new Error("model must not be blank when provided"))
  }
  if (input.variant !== undefined && !rawVariant) {
    return yield* Effect.fail(new Error("variant must not be blank when provided"))
  }

  if (!rawModel && !rawVariant) {
    if (!input.fallback) return undefined
    if (input.validateFallback) {
      yield* input.provider
        .getModel(input.fallback.providerID, input.fallback.modelID)
        .pipe(Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause)))))
    }
    return {
      providerID: input.fallback.providerID,
      modelID: input.fallback.modelID,
      ...(input.fallback.variant ? { variant: input.fallback.variant } : {}),
    }
  }

  let target: { providerID: ProviderID; modelID: ModelID }
  if (rawModel) {
    if (!/^[^/]+\/.+$/.test(rawModel)) {
      yield* log.warn("invalid OpenCode model format", { model: rawModel })
      return yield* Effect.fail(new Error("An OpenCode model must use the provider/model format"))
    }
    target = Provider.parseModel(rawModel)
  } else if (input.fallback) {
    target = { providerID: input.fallback.providerID, modelID: input.fallback.modelID }
  } else if (input.allowDefaultFallback) {
    target = yield* input.provider
      .defaultModel()
      .pipe(Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause)))))
  } else {
    return yield* Effect.fail(new Error("variant requires a target model"))
  }

  const full = yield* input.provider
    .getModel(target.providerID, target.modelID)
    .pipe(Effect.mapError((cause) => (cause instanceof Error ? cause : new Error(String(cause)))))

  if (rawVariant) {
    const available = Object.keys(full.variants ?? {})
    if (!available.includes(rawVariant)) {
      yield* log.warn("invalid OpenCode model variant", {
        providerID: target.providerID,
        modelID: target.modelID,
        variant: rawVariant,
        available,
      })
      const detail = available.length
        ? `Available variants: ${available.join(", ")}`
        : "This model does not support reasoning variants"
      return yield* Effect.fail(
        new Error(`Unknown variant "${rawVariant}" for model ${target.providerID}/${target.modelID}. ${detail}`),
      )
    }
  }

  yield* log.info("resolved OpenCode model override", {
    providerID: target.providerID,
    modelID: target.modelID,
    variant: rawVariant,
  })
  return {
    providerID: target.providerID,
    modelID: target.modelID,
    ...(rawVariant ? { variant: rawVariant } : {}),
  }
})
