# gpt-delegate

A Claude Code plugin that lets Claude hand work to OpenAI GPT through your **ChatGPT account** (the official Codex CLI). The usage comes out of your ChatGPT subscription; no API key is needed. A sidebar panel, **GPT 协作**, shows the live conversation in a Codex-style view, your remaining quota, and pickers for model, reasoning effort and permissions.

一个 Claude Code 插件：Claude 通过你的 ChatGPT 账号（官方 Codex CLI）把活派给 GPT，消耗 ChatGPT 订阅额度，不需要 API Key。侧边栏「GPT 协作」面板用类似 Codex 的样式实时显示对话过程、剩余额度，并可以切换模型、思考强度和权限。

## 安装

在 Claude Code 终端会话的输入框里：

```
/plugin install gpt-delegate --marketplace kk3208421498-cloud/gpt-delegate
```

在命令行里：

```bash
claude plugin install gpt-delegate --marketplace kk3208421498-cloud/gpt-delegate
```

在桌面应用里：点输入框旁边的 **+** → **Plugins** → **Add marketplace**，填 `kk3208421498-cloud/gpt-delegate`，再 **Add plugin**。

这个仓库是私有的：安装的电脑上需要能用 git 读取它（例如先运行 `gh auth login` 和 `gh auth setup-git`）。

**依赖：** Node.js 18+。Codex CLI（`npm i -g @openai/codex`）没装时，插件会在第一次使用时自动安装。

## 使用

1. 输入 `/gpt` 打开「GPT 协作」面板，点 **登录 ChatGPT**。
   - 本机：浏览器自动打开，登录即可，之后一直保持登录。
   - 云端或远程会话：面板会显示验证链接和验证码，在任意设备上打开链接、登录并输入验证码。云端容器是临时的，每个新会话需要重新登录一次。云端环境的网络需要放行 `auth.openai.com`、`chatgpt.com`、`api.openai.com`。
2. 对 Claude 说「让 GPT 来写……」，或者用命令：
   - `/delegate <任务>`：Claude 写好提示词派给 GPT，完成后抽查验收。
   - `/gpt-review [要求]`：GPT 在全新的只读对话里审查改动或指定内容。

| 命令 | 作用 |
|---|---|
| `/gpt` | 打开面板 |
| `/gpt-login [device\|browser]` | 登录 ChatGPT |
| `/gpt-logout` | 退出登录 |
| `/gpt-status` | 登录状态和剩余额度 |
| `/gpt-model [id]` | 切换模型 |
| `/gpt-effort [级别]` | 切换思考强度 |
| `/gpt-sandbox [read-only\|workspace-write]` | 只读或可写 |

Claude 能用的工具：`gpt_execute`（派活，可用 `threadId` 多轮继续）、`gpt_review`（审查）、`gpt_status`（查看状态和额度）。

## 文件

- `hooks/register.tsx`：插件入口，注册命令、工具和面板
- `hooks/actions.ts`：登录、状态刷新、派活的逻辑
- `hooks/panel.tsx`：「GPT 协作」面板
- `bridge/bridge.mjs`：和 `codex app-server` 通信的小脚本（JSON-RPC）
- `commands/`：`/delegate` 和 `/gpt-review` 两个提示词命令
- `tests/`：面板测试（`claude plugin test .`）和测试用的假 Codex
