import type { SessionBarTab } from "@/context/layout"
import { sameWorkspacePath } from "@/pages/layout/helpers"

// A brain's current and historical sessions share its dedicated directory.
export function retargetAssistantTab(
  tabs: SessionBarTab[],
  target: SessionBarTab,
  onServer: (tab: SessionBarTab) => boolean,
) {
  const matches = (tab: SessionBarTab) =>
    !tab.parentID && sameWorkspacePath(tab.directory, target.directory) && onServer(tab)
  const previous = tabs.find(matches)
  if (!previous) return undefined
  const stale = tabs.filter((tab) => matches(tab) && tab.id !== target.id)
  if (!stale.length) return undefined
  const existing = tabs.find((tab) => tab.id === target.id)
  if (existing && !matches(existing)) return undefined
  return {
    stale,
    tabs: tabs.flatMap((tab) => {
      if (tab === previous) return [{ ...target, title: target.title ?? existing?.title }]
      if (matches(tab)) return []
      return [tab]
    }),
  }
}
