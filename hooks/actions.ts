import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { ChangedFile, Item, Login, Prefs, Status, Task } from '../types'
import {
  EFFORT_LABEL,
  PANE,
  PANE_TITLE,
  SANDBOX_LABEL,
  initialLogin,
  initialPrefs,
  initialStatus,
} from './state'

// State references: each file that reads or writes state names its own,
// with literal plugin and key, as the scan requires.
const statusAtom = atom({ plugin: 'gpt-delegate', key: 'status' } as const, initialStatus, {
  shape: 'status-1',
})
const loginAtom = atom({ plugin: 'gpt-delegate', key: 'login' } as const, initialLogin, {
  shape: 'login-1',
})
const prefsAtom = atom({ plugin: 'gpt-delegate', key: 'prefs' } as const, initialPrefs, {
  shape: 'prefs-1',
})
const tasksAtom = atom({ plugin: 'gpt-delegate', key: 'tasks' } as const, [] as Task[], {
  shape: 'tasks-1',
})
// Ids of the reasoning / command / prompt blocks the person has expanded.

type $ = EngineInterface
type BridgeEvent = Record<string, any> & { type: string }

const MAX_TASKS = 20
const STORE_PREFS = 'prefs'

// ---- talking to the bridge -------------------------------------------------

/** Runs one bridge command and hands each JSON line it prints to `onEvent`. */
async function bridge(
  $: $,
  command: string,
  input: Record<string, unknown>,
  onEvent: (event: BridgeEvent) => void | Promise<void>,
  keep?: (stop: () => void) => void,
): Promise<{ code: number | null; stderr: string }> {
  const stream = $.process.spawn({
    argv: ['node', `${$.plugin.root}/bridge/bridge.mjs`, command],
    input: JSON.stringify(input),
  })
  keep?.(() => void stream.return?.(undefined as never))
  let buffer = ''
  let stderr = ''
  for await (const { stream: pipe, text } of stream) {
    if (pipe === 'stderr') {
      stderr = (stderr + text).slice(-2000)
      continue
    }
    buffer += text
    let at = buffer.indexOf('\n')
    while (at >= 0) {
      const line = buffer.slice(0, at).trim()
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf('\n')
      if (!line) continue
      let event: BridgeEvent
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      await onEvent(event)
    }
  }
  const ended = await stream.result
  return { code: ended?.code ?? null, stderr }
}

const NEEDS_CODEX = /npm i -g @openai\/codex/

async function installCodex($: $) {
  await update($, statusAtom, (s): Status => ({ ...s, phase: 'installing', error: null }))
  const ran = await $.process.run(['npm', 'i', '-g', '@openai/codex'], { timeoutMs: 600_000 })
  return ran.exitCode === 0
}

async function applyStatus($: $, event: BridgeEvent) {
  const next: Partial<Status> = {
    phase: 'ready',
    loggedIn: Boolean(event.loggedIn),
    account: event.account ?? null,
    models: event.models ?? [],
    quota: event.quota ?? null,
    loginMode: event.loginMode === 'browser' ? 'browser' : 'device',
    checkedAt: Date.now(),
    error: null,
  }
  await update($, statusAtom, (s): Status => ({ ...s, ...next }))
  await settlePrefs($)
}

let refreshing: Promise<Status> | null = null

/** Reads login, models and quota from Codex, installing Codex when missing. */
export function refreshStatus($: $, canInstall = true): Promise<Status> {
  if (refreshing) return refreshing
  refreshing = (async () => {
    await update($, statusAtom, (s): Status => ({ ...s, phase: s.checkedAt ? s.phase : 'checking' }))
    let error: string | null = null
    try {
      await bridge($, 'status', {}, async event => {
        if (event.type === 'status') await applyStatus($, event)
        if (event.type === 'error') error = String(event.message)
      })
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    if (error && canInstall && NEEDS_CODEX.test(error)) {
      refreshing = null
      if (await installCodex($)) return refreshStatus($, false)
      error = 'Codex CLI 安装失败。请在终端运行：npm i -g @openai/codex'
    }
    if (error) {
      const message = /ENOENT|spawn node/.test(error) ? '找不到 Node.js（需要 18 或更高版本）' : error
      await update($, statusAtom, (s): Status => ({ ...s, phase: 'error', error: message, checkedAt: Date.now() }))
    }
    return read($, statusAtom)
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

// ---- preferences -------------------------------------------------------------

/** Keeps the chosen model and effort valid for what the account offers. */
async function settlePrefs($: $) {
  const status = await read($, statusAtom)
  if (status.models.length === 0) return
  await update($, prefsAtom, prefs => {
    const model =
      status.models.find(m => m.id === prefs.model) ??
      status.models.find(m => m.isDefault) ??
      status.models[0]!
    const effort =
      prefs.effort && model.efforts.includes(prefs.effort)
        ? prefs.effort
        : (model.defaultEffort ?? model.efforts[0] ?? null)
    return model.id === prefs.model && effort === prefs.effort ? prefs : { ...prefs, model: model.id, effort }
  })
}

export async function setPrefs($: $, change: Partial<Prefs>) {
  await update($, prefsAtom, prefs => ({ ...prefs, ...change }))
  if (change.model) {
    const status = await read($, statusAtom)
    const model = status.models.find(m => m.id === change.model)
    if (model && !change.effort) {
      await update($, prefsAtom, p =>
        p.effort && model.efforts.includes(p.effort) ? p : { ...p, effort: model.defaultEffort ?? model.efforts[0] ?? null },
      )
    }
  }
  await $.store.set(STORE_PREFS, await read($, prefsAtom))
}

// ---- login ---------------------------------------------------------------------

let stopLogin: (() => void) | null = null

export async function startLogin($: $, mode?: 'device' | 'browser') {
  const current = await read($, loginAtom)
  if (current.phase === 'starting' || current.phase === 'waiting') return
  const status = await read($, statusAtom)
  const chosen = mode ?? status.loginMode
  await update($, loginAtom, () => ({ ...initialLogin, phase: 'starting', mode: chosen }))
  void (async () => {
    let failure: string | null = null
    try {
      await bridge(
        $,
        'login',
        { mode: chosen },
        async event => {
          if (event.type === 'login') {
            await update($, loginAtom, (l): Login => ({
              ...l,
              phase: 'waiting',
              mode: event.mode === 'browser' ? 'browser' : 'device',
              url: event.url ?? null,
              userCode: event.userCode ?? null,
            }))
          } else if (event.type === 'loginDone') {
            if (!event.success) failure = event.error ?? '登录没有完成'
          } else if (event.type === 'status') {
            await applyStatus($, event)
          } else if (event.type === 'error') {
            failure = String(event.message)
          }
        },
        stop => {
          stopLogin = stop
        },
      )
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err)
    }
    stopLogin = null
    const after = await read($, loginAtom)
    if (after.phase === 'idle') return // cancelled
    if (failure) {
      const hint = /blocked|403|ENOTFOUND|network|connect/i.test(failure)
        ? `${failure}（网络可能拦截了 auth.openai.com，云端环境需要在网络设置里放行它）`
        : failure
      await update($, loginAtom, (l): Login => ({ ...l, phase: 'error', error: hint }))
    } else {
      await update($, loginAtom, () => initialLogin)
      const s = await read($, statusAtom)
      $.ui.toast(s.account?.email ? `已登录 ChatGPT：${s.account.email}` : '已登录 ChatGPT')
    }
  })()
}

export async function cancelLogin($: $) {
  await update($, loginAtom, () => initialLogin)
  stopLogin?.()
  stopLogin = null
}

export async function logout($: $) {
  await bridge($, 'logout', {}, () => {})
  await refreshStatus($)
}

// ---- running a task ------------------------------------------------------------

const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export type RunInput = {
  kind: 'execute' | 'review'
  prompt: string
  threadId?: string
  sandbox?: string
  model?: string
  effort?: string
  cwd?: string
}

type RunOutcome = {
  ok: boolean
  text: string
  threadId: string | null
  files: ChangedFile[]
  tokens: number | null
  durationMs: number | null
  error: string | null
  model: string | null
}

export async function runTask($: $, input: RunInput): Promise<RunOutcome> {
  const status = await refreshIfStale($)
  if (status.phase === 'error') return failed(status.error ?? 'Codex 不可用')
  if (!status.loggedIn)
    return failed('还没有登录 ChatGPT。请让用户输入 /gpt 打开「GPT 协作」面板并点「登录 ChatGPT」，登录后再试。')

  const prefs = await read($, prefsAtom)
  const sandbox = input.kind === 'review' ? 'read-only' : input.sandbox || prefs.sandbox
  const task: Task = {
    id: newId(),
    kind: input.kind,
    prompt: input.prompt,
    startedAt: Date.now(),
    status: 'running',
    threadId: input.threadId ?? null,
    model: input.model || prefs.model,
    effort: input.effort || prefs.effort,
    sandbox,
    items: [],
    error: null,
    tokens: null,
    durationMs: null,
  }
  await update($, tasksAtom, list => [...list, task].slice(-MAX_TASKS))
  void $.ui.open({ id: PANE, title: PANE_TITLE })

  let lastFlush = 0
  const flush = async (force = false) => {
    const now = Date.now()
    if (!force && now - lastFlush < 250) return
    lastFlush = now
    const snapshot: Task = { ...task, items: task.items.map(i => ({ ...i })) }
    await update($, tasksAtom, list => list.map(t => (t.id === task.id ? snapshot : t)))
  }
  const upsert = (id: string, patch: Partial<Item> & { kind: Item['kind'] }) => {
    const found = task.items.find(i => i.id === id)
    if (found) Object.assign(found, patch)
    else task.items.push({ id, isDone: false, ...patch })
  }

  let text = ''
  let error: string | null = null
  const files: ChangedFile[] = []
  try {
    await bridge(
      $,
      input.kind === 'review' ? 'review' : 'run',
      {
        prompt: input.prompt,
        threadId: input.threadId,
        sandbox,
        model: task.model,
        effort: task.effort,
        cwd: input.cwd,
      },
      async event => {
        switch (event.type) {
          case 'thread':
            task.threadId = event.threadId
            task.model = event.model ?? task.model
            await flush(true)
            return
          case 'delta':
            upsert(event.id, { kind: event.kind, text: event.text })
            await flush()
            return
          case 'item': {
            const { type: _t, id, phase, ...rest } = event
            upsert(id, { ...(rest as Partial<Item>), kind: rest.kind, isDone: phase === 'done' })
            if (rest.kind === 'files' && phase === 'done') files.push(...(rest.files ?? []))
            await flush(true)
            return
          }
          case 'quota':
            await update($, statusAtom, (s): Status => ({ ...s, quota: event.quota }))
            return
          case 'warning':
            return
          case 'done':
            text = event.text ?? ''
            task.tokens = event.usage?.totalTokens ?? null
            task.durationMs = event.durationMs ?? Date.now() - task.startedAt
            task.threadId = event.threadId ?? task.threadId
            if (event.status === 'failed' || event.error) error = event.error ?? 'GPT 的任务失败了'
            return
          case 'error':
            error = String(event.message)
            return
        }
      },
    )
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  task.status = error ? 'failed' : 'done'
  task.error = error
  task.durationMs ??= Date.now() - task.startedAt
  for (const item of task.items) item.isDone = true
  await flush(true)
  void refreshStatus($)

  return {
    ok: !error,
    text,
    threadId: task.threadId,
    files,
    tokens: task.tokens,
    durationMs: task.durationMs,
    error,
    model: task.model,
  }
}

const failed = (error: string): RunOutcome => ({
  ok: false,
  text: '',
  threadId: null,
  files: [],
  tokens: null,
  durationMs: null,
  error,
  model: null,
})

async function refreshIfStale($: $) {
  const status = await read($, statusAtom)
  if (status.phase === 'ready' && status.loggedIn && Date.now() - status.checkedAt < 5 * 60_000) return status
  return refreshStatus($)
}

export function describeOutcome(outcome: RunOutcome, kind: 'execute' | 'review') {
  if (!outcome.ok) return `GPT ${kind === 'review' ? '审查' : '任务'}失败：${outcome.error}`
  const meta = [
    outcome.model && `model: ${outcome.model}`,
    outcome.threadId && `threadId: ${outcome.threadId}（传给 gpt_execute 的 threadId 可继续这个对话）`,
    outcome.tokens != null && `tokens: ${outcome.tokens}`,
    outcome.durationMs != null && `用时: ${(outcome.durationMs / 1000).toFixed(1)}s`,
  ].filter(Boolean)
  const changed = outcome.files.length
    ? `\n\nGPT 修改的文件：\n${outcome.files.map(f => `- ${f.path} (+${f.added} -${f.removed})`).join('\n')}`
    : ''
  return `${outcome.text || '（GPT 没有给出文字回答）'}${changed}\n\n---\n${meta.join('\n')}`
}

const pct = (used?: number) => (used == null ? '未知' : `${Math.max(0, Math.round(100 - used))}%`)

export function describeStatus(status: Status, prefs: Prefs) {
  if (status.phase === 'error') return `Codex 不可用：${status.error}`
  if (!status.loggedIn) return '未登录 ChatGPT。请让用户输入 /gpt 打开面板并登录。'
  return [
    `已登录：${status.account?.email ?? '（无邮箱）'}${status.account?.plan ? `，套餐 ${status.account.plan}` : ''}`,
    `当前模型：${prefs.model ?? '默认'}，思考强度：${prefs.effort ?? '默认'}，权限：${prefs.sandbox}`,
    `剩余额度：5 小时 ${pct(status.quota?.primary?.usedPercent)}，每周 ${pct(status.quota?.secondary?.usedPercent)}`,
    `可用模型：${status.models.map(m => m.id).join(', ')}`,
  ].join('\n')
}

