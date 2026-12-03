import type { Login, Prefs, Status } from '../types'

export const PLUGIN = 'gpt-delegate'
export const PANE = 'gpt-delegate-pane'
export const PANE_TITLE = 'GPT 协作'
export const TOOL = (name: string) => `mcp__${PLUGIN}__${name}`

export const initialStatus: Status = {
  phase: 'unknown',
  loggedIn: false,
  account: null,
  models: [],
  quota: null,
  loginMode: 'device',
  checkedAt: 0,
  error: null,
}

export const initialLogin: Login = {
  phase: 'idle',
  mode: 'device',
  url: null,
  userCode: null,
  error: null,
}

export const initialPrefs: Prefs = { model: null, effort: null, sandbox: 'read-only' }

export const EFFORT_LABEL: Record<string, string> = {
  none: '无',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
  ultra: 'Ultra',
}

export const SANDBOX_LABEL: Record<string, string> = {
  'read-only': '只读',
  'workspace-write': '可写',
}
