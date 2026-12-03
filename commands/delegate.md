---
description: 把一项任务派给 GPT 完成（通过 gpt_execute），Claude 负责写提示词和验收
argument-hint: <要交给 GPT 的任务>
---
用户想把下面这项任务交给 GPT 完成：

$ARGUMENTS

请这样做：
1. 先弄清任务需要哪些文件和背景，必要时自己快速看一下相关文件。
2. 调用 `gpt_execute`，写一段完整、独立的提示词：目标、相关文件路径、要求和验收标准都写清楚（GPT 看不到我们的对话）。需要 GPT 直接改文件时把 `sandbox` 设为 `workspace-write`。
3. GPT 完成后，自己抽查结果（读改动的文件、跑必要的检查），有问题就用同一个 `threadId` 让 GPT 继续修改。
4. 最后用简短的话告诉用户 GPT 做了什么、你检查了什么、还有什么需要用户注意。
