import { createStore } from "solid-js/store"

const [liveRunningShells, setLiveRunningShells] = createStore<Record<string, readonly string[] | undefined>>({})

export function setLiveBackgroundShells(sessionID: string, entries: ReadonlyArray<{ id: string; status: string }>) {
  setLiveRunningShells(
    sessionID,
    entries.filter((entry) => entry.status === "running").map((entry) => entry.id),
  )
}

export function isLiveBackgroundShellRunning(sessionID: string, jobID: string): boolean | undefined {
  const running = liveRunningShells[sessionID]
  if (running === undefined) return undefined
  return running.includes(jobID)
}
