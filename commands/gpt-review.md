---
description: 让 GPT 在全新的只读对话里审查改动或指定内容（通过 gpt_review）
argument-hint: [要审查什么，不填则审查未提交的改动]
---
请调用 `gpt_review` 让 GPT 做一次审查。

审查要求：$ARGUMENTS

（如果上面没有写要求，就不填 instructions，让 GPT 审查工作区里未提交的改动。）

拿到 GPT 的审查结果后，逐条判断它是否成立：成立的说明理由并给出修改建议，不成立的说明为什么。不要原样转述，也不要在用户没要求时直接改代码。
