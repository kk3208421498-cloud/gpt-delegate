import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Prefs } from '../types'
import {
  describeOutcome,
  describeStatus,
  logout,
  refreshStatus,
  runTask,
  setPrefs,
  startLogin,
} from './actions'
import type { RunInput } from './actions'
import { drawPane } from './panel'
import {
  EFFORT_LABEL,
  PANE,
  PANE_TITLE,
  SANDBOX_LABEL,
  initialPrefs,
  initialStatus,
} from './state'

// State references: each file that reads or writes state names its own,
// with literal plugin and key, as the scan requires.
const statusAtom = atom({ plugin: 'gpt-delegate', key: 'status' } as const, initialStatus, {
  shape: 'status-1',
})
const prefsAtom = atom({ plugin: 'gpt-delegate', key: 'prefs' } as const, initialPrefs, {
  shape: 'prefs-1',
})

const STORE_PREFS = 'prefs'

// ---- the mod -------------------------------------------------------------------

const COMMANDS = [
  { name: 'gpt', description: '打开「GPT 协作」面板' },
  { name: 'gpt-login', description: '登录 ChatGPT（可加 device 或 browser）', argumentHint: '[device|browser]' },
  { name: 'gpt-logout', description: '退出 ChatGPT 登录' },
  { name: 'gpt-status', description: '查看 GPT 登录状态和剩余额度' },
  { name: 'gpt-model', description: '切换 GPT 模型', argumentHint: '[模型 id]' },
  { name: 'gpt-effort', description: '切换 GPT 思考强度', argumentHint: '[low|medium|high|xhigh|max]' },
  { name: 'gpt-sandbox', description: '切换 GPT 权限：只读或可写', argumentHint: '[read-only|workspace-write]' },
] as const

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    for (const spec of COMMANDS) await $.command.register(spec)

    await $.tool.register({
      name: 'gpt_execute',
      title: '派活给 GPT',
      isDeferred: false,
      description:
        '把一项任务交给 OpenAI GPT（通过用户的 ChatGPT 账号运行 Codex 智能体）。GPT 在项目目录里自己读文件、运行命令，' +
        '在可写权限下还能直接改文件，最后返回它的回答。适合大段写作、生成代码、批量修改、第二意见等耗量大的工作；' +
        '消耗的是用户 ChatGPT 订阅的额度，不是 Claude 的。提示词要写清楚目标、相关文件路径和验收标准，因为 GPT 看不到这段对话。' +
        '要在同一个上下文里继续让它修改，把上次结果里的 threadId 传回来。结果出来后，自己抽查验收再交给用户。',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '交给 GPT 的完整任务说明' },
          threadId: { type: 'string', description: '继续之前的 GPT 对话时填上次返回的 threadId' },
          sandbox: {
            type: 'string',
            enum: ['read-only', 'workspace-write'],
            description: '只读（只看不改）或可写（可以改项目里的文件）；不填用面板里的设置',
          },
          model: { type: 'string', description: '不填用面板里选的模型' },
          effort: { type: 'string', description: '思考强度，不填用面板里的设置' },
          cwd: { type: 'string', description: 'GPT 的工作目录，不填用当前项目目录' },
        },
        required: ['prompt'],
      },
    })
    await $.tool.register({
      name: 'gpt_review',
      title: '让 GPT 审查',
      isDeferred: false,
      isReadOnly: true,
      description:
        '让 GPT 在一个全新的、只读的对话里做代码审查或内容审查，返回发现的问题。' +
        '不填 instructions 时审查工作区里未提交的改动；填了就按 instructions 审查（例如"检查 report.md 的语法和事实错误"）。',
      inputSchema: {
        type: 'object',
        properties: {
          instructions: { type: 'string', description: '要审查什么、关注哪些方面' },
          model: { type: 'string' },
          effort: { type: 'string' },
        },
      },
    })
    await $.tool.register({
      name: 'gpt_status',
      title: 'GPT 状态',
      isDeferred: false,
      isReadOnly: true,
      description: '查看 GPT 是否已登录、当前模型和思考强度、ChatGPT 剩余额度。额度紧张时少派活给 GPT。',
      inputSchema: { type: 'object', properties: {} },
    })

    const stored = (await $.store.get(STORE_PREFS)) as Partial<Prefs> | undefined
    if (stored && typeof stored === 'object') {
      await update($, prefsAtom, p => ({ ...initialPrefs, ...p, ...stored }))
    }
    void refreshStatus($)
    void $.clock.every(10 * 60_000, () => void refreshStatus($))
    return started
  })

  on('tool.run', { tool: 'mcp__gpt-delegate__gpt_execute' }, async ($, e) => {
    const args = e as unknown as RunInput
    const outcome = await runTask($, { ...args, kind: 'execute', prompt: String(args.prompt ?? '') })
    const text = describeOutcome(outcome, 'execute')
    return outcome.ok
      ? { result: { ...outcome }, content: [{ type: 'text' as const, text }] }
      : { result: { error: outcome.error }, isError: true as const, text }
  })

  on('tool.run', { tool: 'mcp__gpt-delegate__gpt_review' }, async ($, e) => {
    const args = e as unknown as { instructions?: string; model?: string; effort?: string }
    const outcome = await runTask($, {
      kind: 'review',
      prompt: args.instructions ?? '',
      model: args.model,
      effort: args.effort,
    })
    const text = describeOutcome(outcome, 'review')
    return outcome.ok
      ? { result: { ...outcome }, content: [{ type: 'text' as const, text }] }
      : { result: { error: outcome.error }, isError: true as const, text }
  })

  on('tool.run', { tool: 'mcp__gpt-delegate__gpt_status' }, async $ => {
    const status = await refreshStatus($)
    const prefs = await read($, prefsAtom)
    const text = describeStatus(status, prefs)
    return { result: { loggedIn: status.loggedIn, quota: status.quota, prefs }, content: [{ type: 'text' as const, text }] }
  })

  on('command.run', { command: 'gpt' }, async $ => {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    void refreshStatus($)
    return { text: '已打开「GPT 协作」面板。' }
  })

  on('command.run', { command: 'gpt-login' }, async ($, e) => {
    const arg = e.args.trim()
    const mode = arg === 'device' || arg === 'browser' ? arg : undefined
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    const status = await refreshStatus($)
    if (status.loggedIn) return { text: `已经登录：${status.account?.email ?? 'ChatGPT'}` }
    await startLogin($, mode)
    return { text: '正在发起登录，验证链接和验证码会显示在「GPT 协作」面板里。' }
  })

  on('command.run', { command: 'gpt-logout' }, async $ => {
    await logout($)
    return { text: '已退出 ChatGPT 登录。' }
  })

  on('command.run', { command: 'gpt-status' }, async $ => {
    const status = await refreshStatus($)
    return { text: describeStatus(status, await read($, prefsAtom)) }
  })

  on('command.run', { command: 'gpt-model' }, async ($, e) => {
    const status = await refreshStatus($)
    const arg = e.args.trim()
    if (!arg) {
      const prefs = await read($, prefsAtom)
      return {
        text: `当前模型：${prefs.model ?? '默认'}\n可选：${status.models.map(m => m.id).join('、') || '（登录后可见）'}`,
      }
    }
    const model = status.models.find(m => m.id === arg || m.name === arg)
    if (!model) return { text: `没有这个模型：${arg}。可选：${status.models.map(m => m.id).join('、')}` }
    await setPrefs($, { model: model.id })
    return { text: `已切换到 ${model.name}` }
  })

  on('command.run', { command: 'gpt-effort' }, async ($, e) => {
    const status = await read($, statusAtom)
    const prefs = await read($, prefsAtom)
    const efforts = status.models.find(m => m.id === prefs.model)?.efforts ?? Object.keys(EFFORT_LABEL)
    const arg = e.args.trim()
    if (!arg) return { text: `当前思考强度：${prefs.effort ?? '默认'}\n可选：${efforts.join('、')}` }
    if (!efforts.includes(arg)) return { text: `当前模型不支持 ${arg}。可选：${efforts.join('、')}` }
    await setPrefs($, { effort: arg })
    return { text: `思考强度已设为 ${EFFORT_LABEL[arg] ?? arg}` }
  })

  on('command.run', { command: 'gpt-sandbox' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg !== 'read-only' && arg !== 'workspace-write') {
      const prefs = await read($, prefsAtom)
      return { text: `当前权限：${SANDBOX_LABEL[prefs.sandbox]}\n可选：read-only（只读）、workspace-write（可写）` }
    }
    await setPrefs($, { sandbox: arg })
    return { text: `GPT 权限已设为${SANDBOX_LABEL[arg]}` }
  })

  on('ui.render', { component: 'Pane', requestId: 'gpt-delegate-pane' }, async ($, e) => drawPane($, e))
}

