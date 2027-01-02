import type { AvailableCommand, SessionConfigOption } from "@agentclientprotocol/sdk"
import type { AcpAgentClient } from "./acp-client"
import type { Advisor } from "@/session/external-schema"
import type { ChannelOptions } from "@/session/channel-schema"

type ConfigSelect = Extract<SessionConfigOption, { type: "select" }>

export function configSelect(client: AcpAgentClient, category: "model" | "mode" | "thought_level") {
  return client.configOptions?.find(
    (item): item is ConfigSelect =>
      item.type === "select" && (item.category === category || (category !== "thought_level" && item.id === category)),
  )
}

export function configSelectValues(option: ConfigSelect) {
  return option.options.flatMap((item) => ("options" in item ? item.options : [item]))
}

export function selectOptions(client: AcpAgentClient, category: "model" | "mode") {
  const option = configSelect(client, category)
  return option ? configSelectValues(option).map((item) => ({ id: item.value, name: item.name ?? item.value })) : []
}

export function modelOptions(client: AcpAgentClient) {
  const configured = selectOptions(client, "model")
  if (configured.length) return configured
  return (client.models?.availableModels ?? []).map((item) => ({
    id: item.modelId,
    name: item.name ?? item.modelId,
  }))
}

export function modeOptions(client: AcpAgentClient) {
  const configured = selectOptions(client, "mode")
  if (configured.length) return configured
  return (client.modes?.availableModes ?? []).map((item) => ({ id: item.id, name: item.name ?? item.id }))
}

export function commandOptions(commands?: AvailableCommand[]): ChannelOptions["commands"] {
  return (commands ?? []).map((item) => ({
    name: item.name,
    ...(item.description ? { description: item.description } : {}),
    ...(item.input?.hint ? { hint: item.input.hint } : {}),
  }))
}

export function channelOptions(
  client: AcpAgentClient,
  advisor: Advisor,
  commands?: AvailableCommand[],
): ChannelOptions {
  const reasoning = configSelect(client, "thought_level")
  return {
    advisor,
    ...(client.model ? { model: client.model } : {}),
    ...(client.mode ? { mode: client.mode } : {}),
    models: modelOptions(client),
    modes: modeOptions(client),
    ...(reasoning && {
      reasoning: reasoning.currentValue,
      reasoningLevels: configSelectValues(reasoning).map((item) => ({ id: item.value, name: item.name ?? item.value })),
    }),
    commands: commandOptions(commands),
    sessionImport: client.canListSessions && Boolean(client.capabilities?.loadSession),
  }
}
