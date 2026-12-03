#!/usr/bin/env node
// gpt-delegate bridge: one short-lived conversation with `codex app-server`
// per call. Reads a JSON request on stdin, writes one JSON event per line on
// stdout. No dependencies beyond Node 18+ and the Codex CLI.
//
//   node bridge.mjs status            -> {"type":"status",...}
//   node bridge.mjs login             -> {"type":"login",...} then {"type":"loginDone",...}
//   node bridge.mjs logout            -> {"type":"logout"}
//   node bridge.mjs run   < {prompt, threadId?, model?, effort?, sandbox?, cwd?}
//   node bridge.mjs review < {instructions?, target?, model?, effort?, cwd?}
//
// Every stream ends with {"type":"done",...} or {"type":"error","message"}.

import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const command = process.argv[2] ?? 'status'
const CODEX = process.env.GPT_DELEGATE_CODEX || 'codex'

const emit = event => process.stdout.write(JSON.stringify(event) + '\n')
const fail = message => {
  emit({ type: 'error', message: String(message) })
  process.exit(1)
}

const readStdin = async () => {
  if (process.stdin.isTTY) return {}
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    return fail('stdin is not JSON')
  }
}

// ---- JSON-RPC over stdio ---------------------------------------------------

const startServer = () => {
  // On Windows the npm-installed `codex` is a .cmd shim, which spawn() can
  // only launch through the shell.
  const child = spawn(CODEX, ['app-server'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: process.env,
    shell: process.platform === 'win32',
    windowsHide: true,
  })
  let nextId = 1
  const pending = new Map()
  const listeners = new Set()
  let stderr = ''

  child.on('error', err =>
    fail(
      err.code === 'ENOENT'
        ? '找不到 Codex CLI。请先运行：npm i -g @openai/codex'
        : `无法启动 Codex：${err.message}`,
    ),
  )
  child.stderr.on('data', d => {
    stderr = (stderr + d).slice(-4000)
  })
  child.on('exit', code => {
    for (const { reject } of pending.values())
      reject(new Error(`Codex 已退出（${code}）${stderr ? '：' + stderr.trim().slice(-500) : ''}`))
    pending.clear()
  })

  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const waiter = pending.get(msg.id)
      if (!waiter) return
      pending.delete(msg.id)
      if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else waiter.resolve(msg.result)
      return
    }
    if (msg.id !== undefined && msg.method) {
      // A request from the server (an approval, a question). We run with
      // approvals off, so refuse anything that still arrives.
      const decline = msg.method.endsWith('requestApproval') || msg.method.endsWith('Approval')
      write(
        decline
          ? { id: msg.id, result: { decision: 'decline' } }
          : { id: msg.id, error: { code: -32601, message: 'not supported by gpt-delegate' } },
      )
      return
    }
    for (const listener of listeners) listener(msg)
  })

  const write = msg => child.stdin.write(JSON.stringify(msg) + '\n')
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      write({ id, method, params })
    })
  const notify = (method, params) => write(params === undefined ? { method } : { method, params })
  const on = listener => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const close = () => {
    try {
      child.stdin.end()
    } catch {}
    setTimeout(() => child.kill('SIGTERM'), 300).unref()
  }

  return { request, notify, on, close }
}

const connect = async () => {
  const server = startServer()
  await server.request('initialize', {
    clientInfo: { name: 'gpt_delegate', title: 'GPT Delegate for Claude Code', version: '0.2.0' },
    capabilities: { experimentalApi: true, requestAttestation: false },
  })
  server.notify('initialized')
  return server
}

// ---- helpers ---------------------------------------------------------------

const isRemote = () =>
  process.env.GPT_DELEGATE_LOGIN === 'device' ||
  process.env.CLAUDE_CODE_REMOTE === 'true' ||
  Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY) ||
  (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)

const quota = window =>
  window
    ? {
        usedPercent: window.usedPercent,
        windowMins: window.windowDurationMins,
        resetsAt: window.resetsAt,
      }
    : null

const readStatus = async server => {
  const [account, models, limits] = await Promise.allSettled([
    server.request('account/read', {}),
    server.request('model/list', { limit: 100 }),
    server.request('account/rateLimits/read', undefined),
  ])
  const acct = account.status === 'fulfilled' ? account.value?.account : null
  const snapshot = limits.status === 'fulfilled' ? limits.value?.rateLimits : null
  return {
    type: 'status',
    loggedIn: Boolean(acct),
    account: acct
      ? { kind: acct.type, email: acct.email ?? null, plan: acct.planType ?? null }
      : null,
    models:
      models.status === 'fulfilled'
        ? (models.value?.data ?? [])
            .filter(m => !m.hidden)
            .map(m => ({
              id: m.model || m.id,
              name: m.displayName || m.model || m.id,
              isDefault: Boolean(m.isDefault),
              defaultEffort: m.defaultReasoningEffort ?? null,
              efforts: (m.supportedReasoningEfforts ?? []).map(o => o.reasoningEffort),
            }))
        : [],
    quota: snapshot
      ? { primary: quota(snapshot.primary), secondary: quota(snapshot.secondary), plan: snapshot.planType ?? null }
      : null,
    loginMode: isRemote() ? 'device' : 'browser',
  }
}

// Turns the server's item notifications into the panel's simpler events.
const forwardItems = (server, threadIdRef) => {
  const texts = new Map()
  let lastAgentText = ''
  let usage = null
  const off = server.on(msg => {
    const p = msg.params ?? {}
    if (threadIdRef.id && p.threadId && p.threadId !== threadIdRef.id) return
    switch (msg.method) {
      case 'item/started':
      case 'item/completed': {
        const item = p.item
        if (!item) return
        const done = msg.method === 'item/completed'
        const base = { type: 'item', id: item.id, phase: done ? 'done' : 'start' }
        if (item.type === 'agentMessage') {
          if (done) lastAgentText = item.text || lastAgentText
          emit({ ...base, kind: 'agent', text: item.text ?? texts.get(item.id) ?? '' })
        } else if (item.type === 'reasoning') {
          const summary = (item.summary ?? []).join('\n\n') || texts.get(item.id) || ''
          emit({ ...base, kind: 'reasoning', text: summary })
        } else if (item.type === 'commandExecution') {
          emit({
            ...base,
            kind: 'command',
            command: item.command,
            exitCode: item.exitCode ?? null,
            durationMs: item.durationMs ?? null,
            output: done ? (item.aggregatedOutput ?? '').slice(-1500) : '',
          })
        } else if (item.type === 'fileChange') {
          emit({
            ...base,
            kind: 'files',
            files: (item.changes ?? []).map(c => ({
              path: c.path,
              kind: typeof c.kind === 'string' ? c.kind : c.kind?.type ?? 'update',
              added: (c.diff?.match(/^\+(?!\+\+)/gm) ?? []).length,
              removed: (c.diff?.match(/^-(?!--)/gm) ?? []).length,
            })),
          })
        } else if (item.type === 'mcpToolCall') {
          emit({ ...base, kind: 'tool', tool: `${item.server}.${item.tool}` })
        } else if (item.type === 'webSearch') {
          emit({ ...base, kind: 'search', query: item.query ?? '' })
        } else if (item.type === 'plan') {
          emit({ ...base, kind: 'plan', text: item.text ?? '' })
        }
        return
      }
      case 'item/agentMessage/delta':
      case 'item/reasoning/summaryTextDelta': {
        const text = (texts.get(p.itemId) ?? '') + (p.delta ?? '')
        texts.set(p.itemId, text)
        emit({
          type: 'delta',
          id: p.itemId,
          kind: msg.method === 'item/agentMessage/delta' ? 'agent' : 'reasoning',
          text,
        })
        return
      }
      case 'thread/tokenUsage/updated':
        usage = p.tokenUsage?.total ?? usage
        return
      case 'error':
        if (!p.willRetry) emit({ type: 'warning', message: p.error?.message ?? 'error' })
        return
      case 'account/rateLimits/updated':
        if (p.rateLimits)
          emit({
            type: 'quota',
            quota: { primary: quota(p.rateLimits.primary), secondary: quota(p.rateLimits.secondary) },
          })
        return
    }
  })
  return { off, last: () => lastAgentText, usage: () => usage }
}

const waitTurn = (server, threadIdRef) =>
  new Promise(resolve => {
    const off = server.on(msg => {
      if (msg.method !== 'turn/completed') return
      if (threadIdRef.id && msg.params?.threadId !== threadIdRef.id) return
      off()
      resolve(msg.params.turn)
    })
  })

const sandboxPolicy = (mode, cwd) =>
  mode === 'workspace-write'
    ? {
        type: 'workspaceWrite',
        writableRoots: cwd ? [cwd] : [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      }
    : mode === 'danger-full-access'
      ? { type: 'dangerFullAccess' }
      : { type: 'readOnly', networkAccess: false }

// ---- commands --------------------------------------------------------------

const main = async () => {
  const input = await readStdin()
  const server = await connect()
  const finish = code => {
    server.close()
    setTimeout(() => process.exit(code), 400)
  }

  if (command === 'status') {
    emit(await readStatus(server))
    emit({ type: 'done' })
    return finish(0)
  }

  if (command === 'logout') {
    await server.request('account/logout', undefined)
    emit({ type: 'logout' })
    emit({ type: 'done' })
    return finish(0)
  }

  if (command === 'login') {
    const device = input.mode ? input.mode === 'device' : isRemote()
    const completed = new Promise(resolve => {
      server.on(msg => {
        if (msg.method === 'account/login/completed') resolve(msg.params)
      })
    })
    const started = await server.request('account/login/start', {
      type: device ? 'chatgptDeviceCode' : 'chatgpt',
    })
    emit({
      type: 'login',
      mode: device ? 'device' : 'browser',
      url: started.verificationUrl ?? started.authUrl,
      userCode: started.userCode ?? null,
    })
    const timeout = new Promise(resolve =>
      setTimeout(() => resolve({ success: false, error: '登录超时（15 分钟）' }), 15 * 60_000),
    )
    const result = await Promise.race([completed, timeout])
    emit({ type: 'loginDone', success: Boolean(result.success), error: result.error ?? null })
    if (result.success) emit(await readStatus(server))
    emit({ type: 'done' })
    return finish(result.success ? 0 : 1)
  }

  if (command === 'run' || command === 'review') {
    const cwd = input.cwd || process.cwd()
    const sandbox = command === 'review' ? 'read-only' : input.sandbox || 'read-only'
    const ref = { id: input.threadId || null }
    const settings = {
      model: input.model || null,
      cwd,
      approvalPolicy: 'never',
      sandbox,
      developerInstructions: input.instructions || null,
    }
    const thread =
      ref.id && command === 'run'
        ? await server.request('thread/resume', { threadId: ref.id, ...settings, excludeTurns: true })
        : await server.request('thread/start', { ...settings, ephemeral: command === 'review' })
    ref.id = thread.thread.id
    emit({ type: 'thread', threadId: ref.id, model: thread.model, effort: input.effort || thread.reasoningEffort || null, sandbox })

    const items = forwardItems(server, ref)
    const turnDone = waitTurn(server, ref)
    if (command === 'run') {
      await server.request('turn/start', {
        threadId: ref.id,
        input: [{ type: 'text', text: input.prompt ?? '', text_elements: [] }],
        effort: input.effort || null,
        summary: 'auto',
        sandboxPolicy: sandboxPolicy(sandbox, cwd),
      })
    } else {
      await server.request('review/start', {
        threadId: ref.id,
        target: input.target ?? (input.prompt
          ? { type: 'custom', instructions: input.prompt }
          : { type: 'uncommittedChanges' }),
      })
    }
    const turn = await turnDone
    items.off()
    const text =
      items.last() ||
      (turn.items ?? []).filter(i => i.type === 'agentMessage').map(i => i.text).join('\n\n')
    emit({
      type: 'done',
      threadId: ref.id,
      status: turn.status,
      error: turn.error?.message ?? null,
      text,
      usage: items.usage(),
      durationMs: turn.durationMs ?? null,
    })
    return finish(turn.status === 'failed' ? 1 : 0)
  }

  fail(`unknown command: ${command}`)
}

main().catch(err => fail(err?.message ?? err))
