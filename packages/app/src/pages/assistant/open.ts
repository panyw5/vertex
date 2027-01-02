import { useLocation, useNavigate } from "@solidjs/router"
import { useSessionTabs } from "@/context/session-tabs"
import { useAssistants } from "@/context/assistant/store"
import type { Assistant } from "@/context/assistant/api"
import { useLanguage } from "@/context/language"

// Resolve only missing bindings. Tab focus, cancellation and navigation belong to the session coordinator.
export function useOpenAssistant() {
  const store = useAssistants()
  const tabs = useSessionTabs()
  const location = useLocation()
  const navigate = useNavigate()
  const { t } = useLanguage()
  return async (assistant: Assistant, options?: { replace?: boolean; recover?: boolean }) => {
    const api = store.api()
    if (!api) throw new Error(t("assistant.unavailable"))
    if (!assistant.brain) return navigate(`/assistant/${encodeURIComponent(assistant.id)}`)
    const from = location.pathname
    const current = assistant.currentSessionID
    const id = current && !options?.recover ? current : (await api.session(assistant.id)).sessionID
    if (store.api() !== api || location.pathname !== from) return
    console.debug("[assistant-sessions] open", id, current === id ? "cached" : "resolved")
    const result = await tabs.activate({ type: "session", directory: assistant.directory, id }, { replace: options?.replace })
    if (result === "failed") throw new Error(t("assistant.loadFailed"))
  }
}
