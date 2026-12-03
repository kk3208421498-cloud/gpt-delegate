import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'gpt-delegate',
  component: 'Pane',
  requestId: 'gpt-delegate-pane',
  props: {
    title: 'GPT 协作',
    isFocused: false,
    bodyColumns: 56,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const

const loggedIn = {
  phase: 'ready',
  loggedIn: true,
  account: { kind: 'chatgpt', email: 'me@example.com', plan: 'plus' },
  models: [
    { id: 'gpt-fake', name: 'GPT Fake', isDefault: true, defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
  ],
  quota: {
    primary: { usedPercent: 12, windowMins: 300, resetsAt: null },
    secondary: { usedPercent: 85, windowMins: 10080, resetsAt: null },
  },
  loginMode: 'device',
  checkedAt: 1,
  error: null,
}

const task = {
  id: 't1',
  kind: 'execute',
  prompt: 'Write the study guide',
  startedAt: 0,
  status: 'done',
  threadId: 'thread-1',
  model: 'gpt-fake',
  effort: 'high',
  sandbox: 'workspace-write',
  items: [
    { id: 'r1', kind: 'reasoning', isDone: true, text: '**Planning** the guide' },
    { id: 'c1', kind: 'command', isDone: true, command: 'ls -la', exitCode: 0, durationMs: 120, output: 'a.txt' },
    { id: 'f1', kind: 'files', isDone: true, files: [{ path: 'guide.md', kind: 'add', added: 40, removed: 0 }] },
    { id: 'a1', kind: 'agent', isDone: true, text: 'Finished **guide.md**.' },
  ],
  error: null,
  tokens: 4500,
  durationMs: 12300,
}

const SHAPES: Record<string, string> = {
  status: 'status-1',
  login: 'login-1',
  prefs: 'prefs-1',
  tasks: 'tasks-1',
  open: 'open-1',
}

/** Answers the plugin's state reads with the values given, under their shape tags. */
const seed = (on: any, values: Record<string, unknown>) =>
  on('state.get', (_: unknown, e: { key: string }, next: (e: unknown) => unknown) =>
    e.key in values ? { value: { value: { shape: SHAPES[e.key], value: values[e.key] }, version: 1 } } : next(e),
  )

test('signed out: the login card is drawn on every surface', async ($, on) => {
  seed(on, { status: { ...loggedIn, loggedIn: false, account: null } })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /连接你的 ChatGPT 账号/ }))?.text).toBeTruthy()
    expect(await ui.find({ key: 'login' })).toBeTruthy()
    await ui.unmount()
  }
})

test('waiting for a device code shows the link and the code', async ($, on) => {
  seed(on, {
    status: { ...loggedIn, loggedIn: false, account: null },
    login: { phase: 'waiting', mode: 'device', url: 'https://auth.openai.com/codex/device', userCode: 'ABCD-1234', error: null },
  })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /ABCD-1234/ }))?.text).toBe('ABCD-1234')
    await ui.unmount()
  }
})

test('signed in: quota, pickers and the conversation are drawn', async ($, on) => {
  seed(on, {
    status: loggedIn,
    prefs: { model: 'gpt-fake', effort: 'high', sandbox: 'workspace-write' },
    tasks: [task],
  })
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /剩余 88%/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /剩余 15%/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /Write the study guide/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /ls -la/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /guide\.md/ }))?.text).toBeTruthy()
    expect((await ui.find({ type: 'Text', text: /已完成/ }))?.text).toBeTruthy()
    expect(await ui.find({ key: 'model' })).toBeTruthy()
    await ui.unmount()
  }
})

test('a reasoning block expands when pressed', async ($, on) => {
  seed(on, { status: loggedIn, tasks: [task] })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'r1' })
  expect(await ui.find({ type: 'Markdown', text: /Planning/ })).toBeTruthy()
  await ui.unmount()
})
