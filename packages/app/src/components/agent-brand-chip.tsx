import { AgentBrandIcon } from "./agent-brand-icon"
import { ProviderChip, type ProviderChipProps } from "./provider-chip"
import { isConsultMentionID, type ConsultMentionID } from "./prompt-input/consult-mentions"

const brands: Record<ConsultMentionID, Pick<ProviderChipProps, "icon" | "tone">> = {
  "gpt-pro": { icon: "openai", tone: "chatgpt" },
  codex: { icon: "openai", tone: "codex" },
  claude: { icon: "anthropic", tone: "claude" },
  grok: { icon: () => <AgentBrandIcon id="grok" />, tone: "grok" },
  dsh: { icon: "deepseek", tone: "deepseek" },
  pi: { icon: () => <AgentBrandIcon id="pi" />, tone: "pi" },
  cline: { icon: () => <AgentBrandIcon id="cline" />, tone: "cline" },
  droid: { icon: () => <AgentBrandIcon id="droid" />, tone: "droid" },
  qoder: { icon: () => <AgentBrandIcon id="qoder" />, tone: "qoder" },
  antigravity: { icon: "antigravity", tone: "antigravity" },
  devin: { icon: () => <AgentBrandIcon id="devin" />, tone: "devin" },
  kiro: { icon: () => <AgentBrandIcon id="kiro" />, tone: "kiro" },
  vibe: { icon: () => <AgentBrandIcon id="vibe" />, tone: "vibe" },
  codebuddy: { icon: () => <AgentBrandIcon id="codebuddy" />, tone: "codebuddy" },
  copilot: { icon: "github-copilot", tone: "copilot" },
  opencode: { icon: "opencode", tone: "opencode" },
}

export function AgentBrandChip(props: { name: string; label: string; compact?: boolean }) {
  const brand = () => {
    const id = props.name.toLowerCase()
    return isConsultMentionID(id) ? brands[id] : { icon: "opencode", tone: "opencode" as const }
  }
  return <ProviderChip {...brand()} label={props.label} compact={props.compact} />
}
