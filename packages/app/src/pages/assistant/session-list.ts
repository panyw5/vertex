import type { AssistantSession } from "@/context/assistant/api"
import { sortTasks, type TaskSort } from "../layout/task-sort"

export function sessionRows(history: readonly AssistantSession[], query: string, sort: TaskSort) {
  const search = query.trim().toLowerCase()
  const items = history
    .filter(
      (item) => !search || item.title.toLowerCase().includes(search) || item.preview?.toLowerCase().includes(search),
    )
    .map((item) => ({
      ...item,
      id: item.sessionID,
      time: {
        created: item.timeStarted,
        updated: sort === "recent" ? (item.timeUpdated ?? item.timeStarted) : item.timeStarted,
      },
    }))
  return sortTasks(items, sort, (item) => item.time.updated)
}
