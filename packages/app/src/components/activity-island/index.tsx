import { getFilename } from "@opencode-ai/core/util/path"
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync-context"
import { useLanguage } from "@/context/language"
import { usePermission } from "@/context/permission"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { useSessionTabs } from "@/context/session-tabs"
import { domainFromDirectory, mainDomain } from "@/pages/layout/extra-agents"
import {
  consultPermissionNotice,
  consultWriteOnceOnly,
  formatExternalPermissionHint,
  parseExternalPermission,
} from "@/pages/session/composer/session-permission-dock-helpers"
import { questionRequestNotFound } from "@/pages/session/composer/session-question-dock-helpers"
import { questionDrafts } from "@/pages/session/composer/session-question-draft"
import { useQuestionResponse } from "@/pages/session/composer/session-question-response"
import { authTokenFromCredentials } from "@/utils/server"
import type {
  IslandAction,
  IslandLabels,
  IslandRequestView,
  IslandSessionView,
  IslandSnapshot,
} from "./protocol"
import {
  activityRequests,
  activitySessions,
  orderRequestQueue,
  promoteRequestInQueue,
  sameActivitySessions,
  sameIslandRequests,
  type ActivitySession,
  type IslandRequestItem,
} from "./sessions"

/**
 * Headless main-window bridge for the standalone macOS Activity Island.
 *
 * Mounts zero DOM and never manipulates a popup window directly. Instead, it:
 * 1. Derives a serializable `IslandSnapshot` from `GlobalSync` + `Permission` + `Language`.
 * 2. Pushes snapshots to the main process via a microtask-coalesced IPC call (fully decoupled
 *    from `global-sdk`'s synchronous SSE `batch()` flush).
 * 3. Executes user actions routed back from the standalone island window by reusing the main
 *    window's permission, question, and tab activation services.
 */
export function ActivityIsland() {
  const platform = usePlatform()
  const host = platform.activityIsland
  if (!host) return null

  const server = useServer()
  const permission = usePermission()
  const sync = useGlobalSync()
  const { interactions } = sync
  const sdk = useGlobalSDK()
  const language = useLanguage()
  const tabs = useSessionTabs()
  const questionResponse = useQuestionResponse()

  const loading = new Set<string>()
  const [queueOrder, setQueueOrder] = createSignal<string[]>([])
  const [respondingQuestions, setRespondingQuestions] = createSignal<Set<string>>(new Set())

  let disposed = false
  let snapshotVersion = 0
  let pushScheduled = false
  let pendingSnapshot: IslandSnapshot | null = null

  function load(name: string) {
    if (sync.loaded(name) || loading.has(name)) return
    loading.add(name)
    console.debug("[activity-island] loading background sessions")
    void sync.project
      .loadSessions(name, { silent: true })
      .then(() => {
        if (sync.loaded(name)) return sync.session.status.refresh(name, "manual")
      })
      .catch((error) => console.warn(`[activity-island] background sync failed error=${String(error)}`))
      .finally(() => loading.delete(name))
  }

  onCleanup(
    sdk.listenAll(({ name, details, domain }) => {
      if (
        details.type !== "permission.asked" &&
        details.type !== "question.asked" &&
        !(details.type === "session.status" && details.properties.status.type !== "idle")
      )
        return
      if (name && domain === domainFromDirectory(name)) load(name)
    }),
  )

  createEffect(() => {
    const connection = server.currentFor(mainDomain)
    if (connection?.type !== "sidecar") return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    const { url, username, password } = connection.http
    const headers = new Headers()
    if (password) headers.set("Authorization", "Basic " + authTokenFromCredentials({ username, password }))
    void (platform.fetch ?? fetch)(
      new Request(new URL("/global/activity", url), {
        headers,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      }),
    )
      .then(async (response) => {
        if (!response.ok) return
        const activity = await response.json()
        if (controller.signal.aborted || !Array.isArray(activity?.items)) return
        for (const item of activity.items) {
          if (item?.kind !== "session" || typeof item.directory !== "string" || !item.directory) continue
          if (domainFromDirectory(item.directory) === mainDomain) load(item.directory)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) console.warn(`[activity-island] activity lookup failed error=${String(error)}`)
      })
  })

  const sessions = createMemo(
    () => {
      const sources = interactions.loaded().flatMap((directory) => {
        const scope = interactions.identity(directory)
        const state = interactions.pending(directory)
        return scope && state ? [{ scope, directory, state }] : []
      })
      return activitySessions(sources, permission.autoResponds)
    },
    undefined,
    { equals: sameActivitySessions },
  )

  const rawRequests = createMemo(() => activityRequests(sessions()), undefined, { equals: sameIslandRequests })

  const orderedRequests = createMemo(
    () => orderRequestQueue(queueOrder(), rawRequests()),
    undefined,
    { equals: sameIslandRequests },
  )

  // Keep queueOrder synchronized outside of memo evaluation.
  createEffect(() => {
    const nextOrder = orderedRequests().map((item) => item.key)
    const prevOrder = queueOrder()
    if (nextOrder.length === prevOrder.length && nextOrder.every((k, i) => k === prevOrder[i])) return
    setQueueOrder(nextOrder)
  })

  const labels = createMemo<IslandLabels>(() => ({
    active: language.t("island.active"),
    pending: language.t("island.pending"),
    working: language.t("agentBackend.working"),
    viewSessions: language.t("island.viewSessions"),
    open: language.t("island.open"),
    openInApp: language.t("island.openInApp"),
    backToRequest: language.t("island.backToRequest"),
    collapse: language.t("island.collapse"),
    questionTitle: language.t("notification.question.title"),
    customReply: language.t("island.customReply"),
    dismiss: language.t("ui.common.dismiss"),
    submit: language.t("ui.common.submit"),
    deny: language.t("ui.permission.deny"),
    allowOnce: language.t("ui.permission.allowOnce"),
    allowAlways: language.t("ui.permission.allowAlways"),
    moreWaitingTemplate: language.t("island.moreWaiting", { count: "{{count}}" }),
    waitedTemplate: language.t("island.waited", { time: "{{time}}" }),
    requestFailed: language.t("common.requestFailed"),
  }))

  const sessionStatusLabel = (row: ActivitySession) => {
    if (row.permission) return language.t("home.recentSessions.status.permission")
    if (row.question) return language.t("home.recentSessions.status.question")
    return row.status === "retry" ? language.t("island.retry") : language.t("agentBackend.working")
  }

  const serializeRequest = (item: IslandRequestItem): IslandRequestView => {
    const project = getFilename(item.session.directory) || item.session.directory
    if (item.kind === "permission") {
      const req = item.permission
      const external = parseExternalPermission(req)
      const writeOnceOnly = consultWriteOnceOnly(req)
      const noticeKey = consultPermissionNotice(req)
      const toolKey = `settings.permissions.tool.${req.permission}.description`
      const toolDescRaw = language.t(toolKey as Parameters<typeof language.t>[0])
      const toolDesc = toolDescRaw === toolKey ? "" : toolDescRaw
      let browserAction = ""
      if (req.permission.startsWith("browser_") && typeof req.metadata?.action === "string") {
        const bKey = `session.permission.browser.action.${req.metadata.action}`
        const bVal = language.t(bKey as Parameters<typeof language.t>[0])
        browserAction = bVal === bKey ? "" : bVal
      }
      const title = external
        ? formatExternalPermissionHint(external) || req.permission
        : [toolDesc, browserAction].filter(Boolean).join(" · ") || req.permission
      const codeLines = external
        ? (() => {
            const list = [...(external.command ? [external.command] : []), ...external.locations]
            if (list.length > 0) return list
            if (external.rawInput != null) return [String(external.rawInput)]
            if (external.description) return [external.description]
            return []
          })()
        : [...req.patterns]

      return {
        kind: "permission",
        key: item.key,
        requestID: req.id,
        sessionKey: item.session.key,
        sessionID: item.session.id,
        sessionTitle: item.session.title,
        directory: item.session.directory,
        subtitle: [project, req.permission].filter(Boolean).join(" · "),
        title,
        consultNotice: noticeKey ? language.t(noticeKey) : null,
        codeLines,
        canAllowAlways: !external && !writeOnceOnly,
        responding: permission.replyState(req, item.session.directory) === "responding",
      }
    }

    const req = item.question
    return {
      kind: "question",
      key: item.key,
      requestID: req.id,
      sessionKey: item.session.key,
      sessionID: item.session.id,
      sessionTitle: item.session.title,
      directory: item.session.directory,
      subtitle: project,
      questions: req.questions.map((q) => ({
        question: q.question,
        multiple: q.multiple === true,
        custom: (q as typeof q & { custom?: boolean }).custom !== false,
        options: (q.options ?? []).map((opt) => ({
          label: opt.label,
          description: opt.description ?? "",
        })),
      })),
      responding: respondingQuestions().has(req.id),
    }
  }

  const schedulePush = (snapshot: IslandSnapshot) => {
    pendingSnapshot = snapshot
    if (pushScheduled) return
    pushScheduled = true
    queueMicrotask(() => {
      pushScheduled = false
      if (disposed || !pendingSnapshot) return
      const payload = pendingSnapshot
      pendingSnapshot = null
      void host
        .pushSnapshot(payload)
        .catch((error) => console.warn(`[activity-island] pushSnapshot failed error=${String(error)}`))
    })
  }

  createEffect(() => {
    const enabled = permission.ready()
    const currentSessions = enabled ? sessions() : []
    const currentRequests = enabled ? orderedRequests() : []

    const sessionViews: IslandSessionView[] = currentSessions.map((row) => ({
      key: row.key,
      id: row.id,
      directory: row.directory,
      projectLabel: getFilename(row.directory) || row.directory,
      title: row.title,
      status: row.status === "retry" ? "retry" : row.status === "busy" ? "busy" : "idle",
      waitingKind: row.permission ? "permission" : row.question ? "question" : null,
      requestID: row.requestID ?? null,
      statusLabel: sessionStatusLabel(row),
    }))

    const requestViews: IslandRequestView[] = currentRequests.map(serializeRequest)

    schedulePush({
      version: ++snapshotVersion,
      enabled,
      sessions: sessionViews,
      requests: requestViews,
      labels: labels(),
    })
  })

  const handleAction = async (action: IslandAction) => {
    console.debug(`[activity-island] bridge handling action type=${action.type} id=${action.actionId}`)
    if (action.type === "request.promote") {
      const match = orderedRequests().find((item) => item.session.key === action.sessionKey)
      if (match) {
        setQueueOrder((prev) => promoteRequestInQueue(prev, match.key))
      }
      await host.pushActionResult({ actionId: action.actionId, ok: true })
      return
    }

    if (action.type === "session.open") {
      const result = await tabs.activate({ type: "session", directory: action.directory, id: action.sessionID })
      console.debug(`[activity-island] bridge session activated id=${action.sessionID} result=${result}`)
      await host.pushActionResult({ actionId: action.actionId, ok: true })
      return
    }

    if (action.type === "permission.decide") {
      try {
        await permission.respond({
          directory: action.directory,
          sessionID: action.sessionID,
          permissionID: action.permissionID,
          response: action.response,
        })
        await host.pushActionResult({
          actionId: action.actionId,
          ok: true,
          text: action.response === "reject" ? language.t("island.denied") : language.t("island.approved"),
        })
      } catch (err) {
        console.error(`[activity-island] bridge permission respond failed id=${action.permissionID}`, err)
        await host.pushActionResult({
          actionId: action.actionId,
          ok: false,
          text: err instanceof Error ? err.message : language.t("common.requestFailed"),
        })
      }
      return
    }

    if (action.type === "question.reply" || action.type === "question.reject") {
      const match = orderedRequests().find(
        (item) => item.kind === "question" && item.question.id === action.requestID,
      )
      const response =
        match && match.kind === "question" ? questionResponse.capture(action.directory, match.question) : undefined
      const submission = response ? questionDrafts.open(response.key).submission : undefined
      if (response && !response.current()) {
        await host.pushActionResult({ actionId: action.actionId, ok: true })
        return
      }
      if (submission && !submission.acquire()) {
        await host.pushActionResult({ actionId: action.actionId, ok: false })
        return
      }

      setRespondingQuestions((prev) => new Set(prev).add(action.requestID))
      try {
        const client = sdk
          .forDomain(domainFromDirectory(action.directory))
          .createClient({ directory: action.directory, throwOnError: true })
        if (action.type === "question.reply") {
          await client.question.reply({ requestID: action.requestID, answers: action.answers })
        } else {
          await client.question.reject({ requestID: action.requestID })
        }
        response?.finish()
        await host.pushActionResult({
          actionId: action.actionId,
          ok: true,
          text: action.type === "question.reply" ? language.t("island.submitted") : language.t("island.dismissed"),
        })
      } catch (err) {
        console.error(`[activity-island] bridge question ${action.type} failed id=${action.requestID}`, err)
        if (questionRequestNotFound(err, action.requestID)) {
          response?.finish(true)
          await host.pushActionResult({
            actionId: action.actionId,
            ok: true,
            text: language.t("island.submitted"),
          })
        } else {
          submission?.release()
          await host.pushActionResult({
            actionId: action.actionId,
            ok: false,
            text: err instanceof Error ? err.message : language.t("common.requestFailed"),
          })
        }
      } finally {
        setRespondingQuestions((prev) => {
          const next = new Set(prev)
          next.delete(action.requestID)
          return next
        })
      }
    }
  }

  const offAction = host.onAction((action) => {
    void handleAction(action)
  })

  onCleanup(() => {
    disposed = true
    offAction()
    void host
      .pushSnapshot({
        version: ++snapshotVersion,
        enabled: false,
        sessions: [],
        requests: [],
        labels: labels(),
      })
      .catch(() => undefined)
  })

  return null
}
