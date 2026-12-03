#!/usr/bin/env node
// A stand-in for `codex app-server` used by the bridge tests: answers the
// requests the bridge sends and plays back a short turn.
import { createInterface } from 'node:readline'

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n')
const notify = (method, params) => send({ method, params })
const THREAD = 'thread-fake-1'

createInterface({ input: process.stdin }).on('line', line => {
  const msg = JSON.parse(line)
  if (msg.id === undefined) return
  const reply = result => send({ id: msg.id, result })
  switch (msg.method) {
    case 'initialize':
      return reply({ userAgent: 'fake' })
    case 'account/read':
      return reply({ account: { type: 'chatgpt', email: 'me@example.com', planType: 'plus' }, requiresOpenaiAuth: true })
    case 'model/list':
      return reply({
        data: [{ id: 'm1', model: 'gpt-fake', displayName: 'GPT Fake', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }] }],
        nextCursor: null,
      })
    case 'account/rateLimits/read':
      return reply({ rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null } } })
    case 'account/login/start':
      reply({ type: 'chatgptDeviceCode', loginId: 'l1', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234' })
      return setTimeout(() => notify('account/login/completed', { loginId: 'l1', success: true, error: null }), 50)
    case 'thread/start':
    case 'thread/resume':
      return reply({ thread: { id: THREAD }, model: msg.params.model ?? 'gpt-fake', reasoningEffort: 'medium' })
    case 'turn/start':
    case 'review/start': {
      reply({ turn: { id: 'turn1' } })
      const t = { threadId: THREAD, turnId: 'turn1' }
      setTimeout(() => {
        notify('item/started', { ...t, item: { type: 'reasoning', id: 'r1', summary: [], content: [] } })
        notify('item/reasoning/summaryTextDelta', { ...t, itemId: 'r1', delta: '**Planning** the change', summaryIndex: 0 })
        notify('item/completed', { ...t, item: { type: 'reasoning', id: 'r1', summary: ['**Planning** the change'], content: [] } })
        notify('item/started', { ...t, item: { type: 'commandExecution', id: 'c1', command: 'ls -la', status: 'inProgress' } })
        notify('item/completed', { ...t, item: { type: 'commandExecution', id: 'c1', command: 'ls -la', aggregatedOutput: 'a.txt\nb.txt\n', exitCode: 0, durationMs: 120 } })
        notify('item/completed', { ...t, item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.txt', kind: { type: 'update' }, diff: '@@\n-old\n+new\n+more\n' }], status: 'completed' } })
        notify('item/agentMessage/delta', { ...t, itemId: 'a1', delta: 'Done: ' })
        notify('item/agentMessage/delta', { ...t, itemId: 'a1', delta: 'updated a.txt.' })
        notify('item/completed', { ...t, item: { type: 'agentMessage', id: 'a1', text: 'Done: updated a.txt.' } })
        notify('thread/tokenUsage/updated', { ...t, tokenUsage: { total: { totalTokens: 1234 } } })
        notify('turn/completed', { threadId: THREAD, turn: { id: 'turn1', items: [], status: 'completed', error: null, durationMs: 900 } })
      }, 20)
      return
    }
    case 'account/logout':
      return reply({})
    default:
      return send({ id: msg.id, error: { code: -32601, message: 'unknown ' + msg.method } })
  }
})
