export type IslandPhase = "hidden" | "collapsed" | "expanding" | "expanded" | "collapsing"
export type IslandView = "sessions" | "request" | "note"
export type IslandOpener = "hover" | "click" | "request"

export type IslandNote = {
  text: string
  ok: boolean
}

export type IslandSessionView = {
  key: string
  id: string
  directory: string
  projectLabel: string
  title: string
  status: "busy" | "retry" | "idle"
  waitingKind: "permission" | "question" | null
  requestID: string | null
  statusLabel: string
}

export type IslandPermissionView = {
  kind: "permission"
  key: string
  requestID: string
  sessionKey: string
  sessionID: string
  sessionTitle: string
  directory: string
  subtitle: string
  title: string
  consultNotice: string | null
  codeLines: string[]
  canAllowAlways: boolean
  responding: boolean
}

export type IslandQuestionOptionView = {
  label: string
  description: string
}

export type IslandQuestionPromptView = {
  question: string
  multiple: boolean
  custom: boolean
  options: IslandQuestionOptionView[]
}

export type IslandQuestionView = {
  kind: "question"
  key: string
  requestID: string
  sessionKey: string
  sessionID: string
  sessionTitle: string
  directory: string
  subtitle: string
  questions: IslandQuestionPromptView[]
  responding: boolean
}

export type IslandRequestView = IslandPermissionView | IslandQuestionView

export type IslandLabels = {
  active: string
  pending: string
  working: string
  viewSessions: string
  open: string
  openInApp: string
  backToRequest: string
  collapse: string
  questionTitle: string
  customReply: string
  dismiss: string
  submit: string
  deny: string
  allowOnce: string
  allowAlways: string
  moreWaitingTemplate: string
  waitedTemplate: string
  requestFailed: string
}

export type IslandSnapshot = {
  version: number
  enabled: boolean
  sessions: IslandSessionView[]
  requests: IslandRequestView[]
  labels: IslandLabels
}

export type IslandWindowState = {
  revision: number
  visible: boolean
  mainFocused: boolean
  panelFocused: boolean
  ignoringMouse: boolean
  bandHeight: number
  hasNotch: boolean
  maxBodyHeight: number
}

export type IslandSurfaceState = {
  revision: number
  phase: IslandPhase
  width: number
  height: number
  pointerHit: boolean
  allowImmediateShrink?: boolean
}

export type IslandAction =
  | {
      actionId: string
      type: "permission.decide"
      directory: string
      sessionID: string
      permissionID: string
      response: "once" | "always" | "reject"
    }
  | {
      actionId: string
      type: "question.reply"
      directory: string
      sessionID: string
      requestID: string
      answers: string[][]
    }
  | {
      actionId: string
      type: "question.reject"
      directory: string
      sessionID: string
      requestID: string
    }
  | {
      actionId: string
      type: "session.open"
      directory: string
      sessionID: string
    }
  | {
      actionId: string
      type: "app.open-main"
    }
  | {
      actionId: string
      type: "request.promote"
      sessionKey: string
    }

export type IslandActionResult = {
  actionId: string
  ok: boolean
  text?: string
}

/** Bridge exposed by the main Electron window preload to ActivityIslandBridge. */
export type IslandHostBridge = {
  pushSnapshot(snapshot: IslandSnapshot): Promise<void>
  onAction(listener: (action: IslandAction) => void): () => void
  pushActionResult(result: IslandActionResult): Promise<void>
}

/** Least-privilege API exposed by the dedicated preload to the standalone island window. */
export type IslandPanelApi = {
  getInitialState(): Promise<{ snapshot: IslandSnapshot | null; windowState: IslandWindowState }>
  onSnapshot(listener: (snapshot: IslandSnapshot) => void): () => void
  onWindowState(listener: (state: IslandWindowState) => void): () => void
  onActionResult(listener: (result: IslandActionResult) => void): () => void
  updateSurface(surface: IslandSurfaceState): Promise<void>
  dispatchAction(action: IslandAction): Promise<void>
  log?(level: "debug" | "info" | "warn" | "error", message: string): void
}

export const ISLAND_STAGE_WIDTH = 532
export const ISLAND_OPEN_MARGIN_BOTTOM = 40
export const ISLAND_NOTCH_CUTOUT_WIDTH = 200
export const ISLAND_SHRINK_DELAY_MS = 340
