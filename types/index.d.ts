export type QuotaWindow = {
  usedPercent: number
  windowMins: number | null
  resetsAt: number | null
}

export type ModelInfo = {
  id: string
  name: string
  isDefault: boolean
  defaultEffort: string | null
  efforts: string[]
}

export type Status = {
  phase: 'unknown' | 'checking' | 'installing' | 'ready' | 'error'
  loggedIn: boolean
  account: { kind: string; email: string | null; plan: string | null } | null
  models: ModelInfo[]
  quota: { primary: QuotaWindow | null; secondary: QuotaWindow | null } | null
  loginMode: 'device' | 'browser'
  checkedAt: number
  error: string | null
}

export type Login = {
  phase: 'idle' | 'starting' | 'waiting' | 'error'
  mode: 'device' | 'browser'
  url: string | null
  userCode: string | null
  error: string | null
}

export type Prefs = {
  model: string | null
  effort: string | null
  sandbox: 'read-only' | 'workspace-write'
}

export type ChangedFile = { path: string; kind: string; added: number; removed: number }

export type Item = {
  id: string
  kind: 'agent' | 'reasoning' | 'command' | 'files' | 'tool' | 'search' | 'plan'
  isDone: boolean
  text?: string
  command?: string
  exitCode?: number | null
  durationMs?: number | null
  output?: string
  files?: ChangedFile[]
  tool?: string
  query?: string
}

export type Task = {
  id: string
  kind: 'execute' | 'review'
  prompt: string
  startedAt: number
  status: 'running' | 'done' | 'failed'
  threadId: string | null
  model: string | null
  effort: string | null
  sandbox: string
  items: Item[]
  error: string | null
  tokens: number | null
  durationMs: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'gpt-delegate': {
      status: Shaped<Status>
      login: Shaped<Login>
      prefs: Shaped<Prefs>
      tasks: Shaped<Task[]>
      open: Shaped<string[]>
    }
  }
}
