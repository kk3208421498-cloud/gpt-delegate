import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Item, Login, Prefs, QuotaWindow, Status, Task } from '../types'
import { cancelLogin, logout, refreshStatus, setPrefs, startLogin } from './actions'
import {
  EFFORT_LABEL,
  SANDBOX_LABEL,
  initialStatus,
  initialLogin,
  initialPrefs,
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
const openAtom = atom({ plugin: 'gpt-delegate', key: 'open' } as const, [] as string[], {
  shape: 'open-1',
})

type $ = EngineInterface
// The surface's element table: whatever `$.ui.resolve(e)` hands back.
type El = ReturnType<EngineInterface['ui']['resolve']>
type Ctx = {
  el: any
  width: number
  open: Set<string>
  surface: string
}

const SHOWN_TASKS = 4
const SHOWN_ITEMS = 14

// ---- small helpers ---------------------------------------------------------

function toggle($: $, id: string) {
  return update($, openAtom, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id].slice(-200)))
}

const seconds = (ms: number | null | undefined) =>
  ms == null ? '' : ms < 60_000 ? `${(ms / 1000).toFixed(1)} 秒` : `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`

const tokens = (n: number | null) => (n == null ? '' : n >= 1000 ? `${(n / 1000).toFixed(1)}k tokens` : `${n} tokens`)

function clock(at: number) {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function resetIn(resetsAt: number | null) {
  if (!resetsAt) return ''
  const mins = Math.max(0, Math.round((resetsAt * 1000 - Date.now()) / 60_000))
  if (mins < 60) return `${mins} 分钟后重置`
  if (mins < 48 * 60) return `${Math.floor(mins / 60)} 小时 ${mins % 60} 分后重置`
  return `${Math.round(mins / 1440)} 天后重置`
}

function firstLine(text: string, max = 80) {
  const line = text.replace(/[*_`#>]/g, '').split('\n').find(l => l.trim()) ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

const plan = (p: string | null | undefined) =>
  p ? ({ plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise', free: 'Free' } as Record<string, string>)[p] ?? p : null

// ---- sections --------------------------------------------------------------

function Header($: $, { el, width }: Ctx, status: Status) {
  const { Box, Text } = el
  const dot =
    status.phase === 'error' ? (
      <Text color="error">● 不可用</Text>
    ) : status.phase !== 'ready' ? (
      <Text color="warning">● 连接中</Text>
    ) : status.loggedIn ? (
      <Text color="success">● 已连接</Text>
    ) : (
      <Text dimColor>○ 未登录</Text>
    )
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between" width={width}>
        <Text size="heading" weight="semibold">
          ⬡ GPT 协作
        </Text>
        {dot}
      </Box>
      {status.loggedIn && status.account && (
        <Text dimColor size="footnote">
          {status.account.email ?? 'ChatGPT 账号'}
          {plan(status.account.plan) ? ` · ${plan(status.account.plan)}` : ''}
        </Text>
      )}
    </Box>
  )
}

function QuotaBar($: $, { el }: Ctx, label: string, window: QuotaWindow | null, barWidth: number) {
  const { Box, Text } = el
  if (!window) return null
  const left = Math.max(0, Math.min(100, 100 - window.usedPercent))
  const filled = Math.round((left / 100) * barWidth)
  const color = left > 50 ? 'success' : left > 20 ? 'warning' : 'error'
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" justifyContent="space-between">
        <Text size="footnote">{label}</Text>
        <Text size="footnote" tabular>
          <Text color={color} weight="semibold">
            剩余 {Math.round(left)}%
          </Text>
          <Text dimColor>{window.resetsAt ? `  ${resetIn(window.resetsAt)}` : ''}</Text>
        </Text>
      </Box>
      <Text mono>
        <Text color={color}>{'━'.repeat(filled)}</Text>
        <Text dimColor>{'━'.repeat(barWidth - filled)}</Text>
      </Text>
    </Box>
  )
}

function Quota($: $, ctx: Ctx, status: Status) {
  const { Box, Text } = ctx.el
  if (!status.loggedIn) return null
  const bar = Math.max(10, Math.min(48, ctx.width - 2))
  const q = status.quota
  return (
    <Box flexDirection="column" gap={1}>
      {q?.primary || q?.secondary ? (
        <Box flexDirection="column" gap={1}>
          {QuotaBar($, ctx, '5 小时额度', q?.primary ?? null, bar)}
          {QuotaBar($, ctx, '每周额度', q?.secondary ?? null, bar)}
        </Box>
      ) : (
        <Text dimColor size="footnote">
          额度信息暂不可用
        </Text>
      )}
    </Box>
  )
}

function Controls($: $, ctx: Ctx, status: Status, prefs: Prefs) {
  const { el } = ctx
  const { Box, Select, Text } = el
  if (!status.loggedIn || status.models.length === 0) return null
  const model = status.models.find(m => m.id === prefs.model) ?? status.models[0]!
  const efforts = model.efforts.length ? model.efforts : ['medium']
  const row = ctx.width >= 72
  return (
    <Box flexDirection={row ? 'row' : 'column'} gap={1} flexWrap="wrap">
      <Select
        key="model"
        label="模型"
        value={model.id}
        options={status.models.map(m => ({ value: m.id, label: m.isDefault ? `${m.name}（默认）` : m.name }))}
        onSelect={(value: string) => setPrefs($, { model: value })}
      />
      <Select
        key="effort"
        label="思考"
        value={prefs.effort && efforts.includes(prefs.effort) ? prefs.effort : (model.defaultEffort ?? efforts[0]!)}
        options={efforts.map(v => ({ value: v, label: EFFORT_LABEL[v] ?? v }))}
        onSelect={(value: string) => setPrefs($, { effort: value })}
      />
      <Select
        key="sandbox"
        label="权限"
        value={prefs.sandbox}
        options={[
          { value: 'read-only', label: '只读 · 只看不改' },
          { value: 'workspace-write', label: '可写 · 能改项目文件' },
        ]}
        onSelect={(value: string) => setPrefs($, { sandbox: value === 'workspace-write' ? 'workspace-write' : 'read-only' })}
      />
      {ctx.surface === 'mobile' && (
        <Text dimColor size="footnote">
          也可以用 /gpt-model、/gpt-effort、/gpt-sandbox 切换
        </Text>
      )}
    </Box>
  )
}

function LoginCard($: $, ctx: Ctx, status: Status, login: Login) {
  const { el } = ctx
  const { Box, Button, Link, Text } = el
  if (status.phase === 'checking' || status.phase === 'unknown') {
    return <Text dimColor>正在连接 Codex…</Text>
  }
  if (status.phase === 'installing') {
    return <Text color="warning">正在安装 Codex CLI，第一次大约需要一分钟…</Text>
  }
  if (status.phase === 'error') {
    return (
      <Box flexDirection="column" gap={1} borderStyle="round" borderColor="error" paddingX={1}>
        <Text color="error" weight="semibold">
          Codex 不可用
        </Text>
        <Text>{status.error}</Text>
        <Button key="retry" variant="primary" onPress={() => refreshStatus($)}>
          重试
        </Button>
      </Box>
    )
  }
  if (status.loggedIn) return null

  if (login.phase === 'waiting' || login.phase === 'starting') {
    const device = login.mode === 'device'
    return (
      <Box flexDirection="column" gap={1} borderStyle="round" borderColor="suggestion" paddingX={1} paddingY={1}>
        <Text weight="semibold">{device ? '用验证码登录 ChatGPT' : '在浏览器里登录 ChatGPT'}</Text>
        {login.phase === 'starting' ? (
          <Text dimColor>正在获取登录链接…</Text>
        ) : (
          <Box flexDirection="column" gap={1}>
            {login.url && <Link href={login.url} label={device ? '① 打开验证页面 ↗' : '打开登录页面 ↗'} />}
            {device && login.userCode && (
              <Box flexDirection="column">
                <Text dimColor size="footnote">
                  ② 登录后输入这个验证码
                </Text>
                <Text mono size="title" weight="bold" color="suggestion">
                  {login.userCode}
                </Text>
              </Box>
            )}
            <Text dimColor size="footnote">
              {device ? '验证码 15 分钟内有效。完成后面板会自动刷新。' : '登录完成后面板会自动刷新。'}
            </Text>
          </Box>
        )}
        <Button key="cancel-login" onPress={() => cancelLogin($)}>
          取消
        </Button>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1} borderStyle="round" borderColor="subtle" paddingX={1} paddingY={1}>
      <Text weight="semibold">连接你的 ChatGPT 账号</Text>
      <Text dimColor size="footnote">
        GPT 用的是你 ChatGPT 订阅里的 Codex 额度，不需要 API Key。
      </Text>
      {login.phase === 'error' && <Text color="error">{login.error}</Text>}
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        <Button key="login" variant="primary" onPress={() => startLogin($)}>
          登录 ChatGPT
        </Button>
        {status.loginMode === 'browser' ? (
          <Button key="login-device" onPress={() => startLogin($, 'device')}>
            用验证码登录
          </Button>
        ) : (
          <Button key="login-browser" onPress={() => startLogin($, 'browser')}>
            用浏览器登录
          </Button>
        )}
      </Box>
      {status.loginMode === 'device' && (
        <Text dimColor size="footnote">
          这是远程或云端会话，会用验证码登录：在手机或电脑上打开链接并输入验证码即可。
        </Text>
      )}
    </Box>
  )
}

// ---- conversation ------------------------------------------------------------

function Prompt($: $, ctx: Ctx, task: Task) {
  const { el } = ctx
  const { Box, Button, Text } = el
  const id = `${task.id}:prompt`
  const isOpen = ctx.open.has(id)
  const long = task.prompt.length > 280 || task.prompt.split('\n').length > 5
  const tags = [
    task.kind === 'review' ? '审查' : null,
    task.model,
    task.effort ? `思考 ${EFFORT_LABEL[task.effort] ?? task.effort}` : null,
    SANDBOX_LABEL[task.sandbox] ?? task.sandbox,
  ].filter(Boolean)
  return (
    <Box flexDirection="column" alignItems="flex-end">
      <Text dimColor size="caption">
        Claude → GPT · {clock(task.startedAt)}
      </Text>
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor="promptBorder"
        paddingX={1}
        width={Math.max(20, Math.min(ctx.width, Math.round(ctx.width * 0.92)))}
      >
        <Text maxLines={isOpen ? undefined : 5}>{task.prompt || (task.kind === 'review' ? '审查未提交的改动' : '')}</Text>
        <Box flexDirection="row" justifyContent="space-between">
          <Text dimColor size="caption">
            {tags.join(' · ')}
          </Text>
          {long && (
            <Button key={id} plain dimColor onPress={() => toggle($, id)}>
              {isOpen ? '收起' : '展开全文'}
            </Button>
          )}
        </Box>
      </Box>
    </Box>
  )
}

function Reasoning($: $, ctx: Ctx, item: Item) {
  const { el } = ctx
  const { Box, Button, Markdown, Text } = el
  const text = item.text ?? ''
  if (!text.trim()) {
    return item.isDone ? null : (
      <Text dimColor italic>
        ◌ 思考中…
      </Text>
    )
  }
  const isOpen = ctx.open.has(item.id)
  return (
    <Box flexDirection="column">
      <Button key={item.id} plain dimColor onPress={() => toggle($, item.id)}>
        <Text italic dimColor>
          {isOpen ? '▾' : '▸'} {item.isDone ? '思考' : '思考中'} · {firstLine(text, Math.max(20, ctx.width - 14))}
        </Text>
      </Button>
      {isOpen && (
        <Box paddingLeft={2}>
          <Markdown text={text} dimColor />
        </Box>
      )}
    </Box>
  )
}

function Command($: $, ctx: Ctx, item: Item) {
  const { el } = ctx
  const { Box, Button, Code, Text } = el
  const running = !item.isDone
  const ok = item.exitCode === 0 || (item.isDone && item.exitCode == null)
  const isOpen = ctx.open.has(item.id)
  const output = (item.output ?? '').trim()
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={running ? 'bashBorder' : ok ? 'subtle' : 'error'}
      paddingX={1}
    >
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text mono maxLines={isOpen ? undefined : 2}>
          <Text color="bashBorder">$ </Text>
          {item.command}
        </Text>
      </Box>
      <Box flexDirection="row" justifyContent="space-between">
        <Text size="caption">
          {running ? (
            <Text color="warning">● 运行中…</Text>
          ) : ok ? (
            <Text color="success">✓ 完成</Text>
          ) : (
            <Text color="error">✗ 退出码 {item.exitCode}</Text>
          )}
          <Text dimColor>{item.durationMs != null ? ` · ${seconds(item.durationMs)}` : ''}</Text>
        </Text>
        {output && (
          <Button key={item.id} plain dimColor onPress={() => toggle($, item.id)}>
            {isOpen ? '收起输出' : '查看输出'}
          </Button>
        )}
      </Box>
      {isOpen && output && <Code source={output} wrap="wrap" />}
    </Box>
  )
}

function Files($: $, ctx: Ctx, item: Item) {
  const { Box, Text } = ctx.el
  const files = item.files ?? []
  if (files.length === 0) return null
  const added = files.reduce((n, f) => n + f.added, 0)
  const removed = files.reduce((n, f) => n + f.removed, 0)
  const verb = (k: string) => (k === 'add' ? '新建' : k === 'delete' ? '删除' : '修改')
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
      <Text size="footnote" weight="semibold">
        ✎ {item.isDone ? '已改动' : '正在改动'} {files.length} 个文件{'  '}
        <Text color="diffAdded">+{added}</Text> <Text color="diffRemoved">−{removed}</Text>
      </Text>
      {files.slice(0, 12).map(f => (
        <Text size="footnote">
          <Text dimColor>{verb(f.kind)} </Text>
          <Text mono>{f.path}</Text>
          {'  '}
          <Text color="diffAdded">+{f.added}</Text> <Text color="diffRemoved">−{f.removed}</Text>
        </Text>
      ))}
      {files.length > 12 && <Text dimColor size="footnote">还有 {files.length - 12} 个文件</Text>}
    </Box>
  )
}

function ItemView($: $, ctx: Ctx, item: Item) {
  const { Markdown, Text } = ctx.el
  switch (item.kind) {
    case 'agent':
      return item.text ? <Markdown text={item.text} /> : null
    case 'reasoning':
      return Reasoning($, ctx, item)
    case 'command':
      return Command($, ctx, item)
    case 'files':
      return Files($, ctx, item)
    case 'tool':
      return (
        <Text dimColor size="footnote">
          ⚙ 调用工具 {item.tool}
        </Text>
      )
    case 'search':
      return (
        <Text dimColor size="footnote">
          ⌕ 搜索网页 {item.query}
        </Text>
      )
    case 'plan':
      return item.text ? <Markdown text={item.text} dimColor /> : null
  }
}

function Footer($: $, ctx: Ctx, task: Task) {
  const { Text } = ctx.el
  if (task.status === 'running') {
    return <Text color="suggestion">● GPT 正在工作…</Text>
  }
  const parts = [seconds(task.durationMs), tokens(task.tokens)].filter(Boolean).join(' · ')
  return task.status === 'failed' ? (
    <Text color="error">✗ 失败：{task.error}</Text>
  ) : (
    <Text dimColor size="caption">
      ✓ 已完成{parts ? ` · ${parts}` : ''}
    </Text>
  )
}

function TaskView($: $, ctx: Ctx, task: Task) {
  const { Box, Text } = ctx.el
  const items = task.items.filter(i => i.kind !== 'reasoning' || (i.text ?? '').trim() || !i.isDone)
  const hidden = Math.max(0, items.length - SHOWN_ITEMS)
  return (
    <Box flexDirection="column" gap={1}>
      {Prompt($, ctx, task)}
      <Box flexDirection="column" gap={1}>
        <Text dimColor size="caption">
          GPT
        </Text>
        {hidden > 0 && (
          <Text dimColor size="footnote">
            …前面还有 {hidden} 步
          </Text>
        )}
        {items.slice(hidden).map(item => ItemView($, ctx, item))}
        {Footer($, ctx, task)}
      </Box>
    </Box>
  )
}

function Conversation($: $, ctx: Ctx, tasks: Task[]) {
  const { el } = ctx
  const { Box, Button, Text } = el
  if (tasks.length === 0) {
    return (
      <Box flexDirection="column" paddingY={1}>
        <Text dimColor>还没有任务。</Text>
        <Text dimColor size="footnote">
          对 Claude 说「让 GPT 来写…」，或者用 /delegate 派活、/gpt-review 让 GPT 审查。
        </Text>
      </Box>
    )
  }
  const showAll = ctx.open.has('all-tasks')
  const shown = showAll ? tasks : tasks.slice(-SHOWN_TASKS)
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between">
        <Text weight="semibold" size="footnote">
          对话过程
        </Text>
        <Box flexDirection="row" gap={1}>
          {tasks.length > SHOWN_TASKS && (
            <Button key="all-tasks" plain dimColor onPress={() => toggle($, 'all-tasks')}>
              {showAll ? '只看最近' : `显示全部 ${tasks.length} 个`}
            </Button>
          )}
          {tasks.every(t => t.status !== 'running') && (
            <Button key="clear" plain dimColor onPress={() => update($, tasksAtom, () => [])}>
              清空
            </Button>
          )}
        </Box>
      </Box>
      {shown.map((task, i) => (
        <Box flexDirection="column" gap={1}>
          {i > 0 && <Text dimColor>{'─'.repeat(Math.max(8, Math.min(ctx.width, 60)))}</Text>}
          {TaskView($, ctx, task)}
        </Box>
      ))}
    </Box>
  )
}

function AccountActions($: $, ctx: Ctx, status: Status) {
  const { el } = ctx
  const { Box, Button } = el
  if (!status.loggedIn) return null
  return (
    <Box flexDirection="row" gap={2}>
      <Button key="refresh" plain dimColor onPress={() => refreshStatus($)}>
        ↻ 刷新额度
      </Button>
      <Button key="logout" plain dimColor onPress={() => logout($)}>
        退出登录
      </Button>
    </Box>
  )
}

// ---- the pane ------------------------------------------------------------------

export async function drawPane($: $, e: any) {
  const el = $.ui.resolve(e) as El & Record<string, any>
  const [status, login, prefs, tasks, open] = await Promise.all([
    read($, statusAtom),
    read($, loginAtom),
    read($, prefsAtom),
    read($, tasksAtom),
    read($, openAtom),
  ])
  const width = Math.max(24, (e.props?.bodyColumns as number | undefined) ?? e.viewport?.columns ?? 60)
  const ctx: Ctx = { el, width, open: new Set(open), surface: e.surface }
  const { Box, Text } = el

  return (
    <Box flexDirection="column" gap={1} paddingX={1}>
      {Header($, ctx, status)}
      {LoginCard($, ctx, status, login)}
      {Quota($, ctx, status)}
      {Controls($, ctx, status, prefs)}
      {AccountActions($, ctx, status)}
      {status.loggedIn || tasks.length > 0 ? (
        <Box flexDirection="column" gap={1}>
          <Text dimColor>{'─'.repeat(Math.max(8, Math.min(width - 2, 60)))}</Text>
          {Conversation($, ctx, tasks)}
        </Box>
      ) : null}
    </Box>
  )
}
