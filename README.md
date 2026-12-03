# codex-whisper

Give every non-GPT model in Codex its own voice and reflexes — lightweight lifecycle hooks for Gemini, Claude, DeepSeek, and other non-GPT models, with zero overhead for GPT.

面向 Codex / ChatGPT 桌面端的按模型分流 Hook：在会话启动、发消息与子代理启动时，悄悄给不同模型塞入各自最顺手的提示词片段，同时让 GPT / OpenAI 原生模型保持清爽。

## 分流规则

| 模型族                                                   | `SessionStart`（开新对话 / 恢复 / 压缩）                                | `UserPromptSubmit`（每轮发消息） | `SubagentStart`（子代理）     |
| -------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------- | ----------------------------- |
| **OpenAI 原生**（`gpt-*`、`codex-*`、`o1`/`o3`/`o4` 等） | 跳过                                                                    | 跳过                             | 跳过                          |
| **Gemini**（`gemini-*`）                                 | 注入文件链接 + 长任务进度 + `apply_patch` 编辑规则 + 「轻松搭子风」人设 | 仅追加轻量人设（不重复塞长规则） | 仅注入 `apply_patch` 编辑规则 |
| **其他非 GPT**（`claude-*`、`deepseek-*` 等）            | 注入文件链接 + 长任务进度 + `apply_patch` 编辑规则                      | 跳过（省 token）                 | 仅注入 `apply_patch` 编辑规则 |

## 目录结构

- `.agents/plugins/marketplace.json`：Codex 插件市场清单（支持直接通过 Git 仓库安装）。
- `.codex-plugin/plugin.json`：Codex 插件元信息、图标与生命周期钩子声明。
- `assets/`：插件市场与输入框图标（`logo.png`、`icon.png`）。
- `hooks/hooks.json`：插件内置钩子清单（使用 `${PLUGIN_ROOT}`，跨设备无需硬编码路径）。
- `hooks/model-rules.mjs`：零依赖 Node.js Hook 入口，根据 `hook_event_name`、`model`、`agent_id` 动态拼接文案。
- `hooks/gemini-persona.md`：Gemini 主对话的「轻松搭子风」人设。
- `hooks/non-gpt-main.md`：非 GPT 主对话用的文件 Markdown 链接与长任务进度播报规则。
- `hooks/non-gpt-file-editing.md`：非 GPT 主对话与子代理共用的 `apply_patch <<'EOF'` 文件编辑规则（让 Codex 正确拦截并记录原生 diff）。
- `install.mjs`：可选的独立用户层安装脚本，将 `hooks/*` 复制到 `$CODEX_HOME/hooks/` 并合并 `$CODEX_HOME/hooks.json`。

## 安装与使用

需要 Node.js 18+（建议 Node 20+）。

### 方式一：通过 Codex 插件市场安装

```bash
codex plugin marketplace add https://github.com/JaxsonWang/codex-whisper.git
codex plugin add codex-whisper@codex-whisper
```

更新插件市场快照：

```bash
codex plugin marketplace upgrade codex-whisper
```

### 方式二：直接安装为本地用户层 Hook

```bash
node install.mjs
```

> 注意：插件方式与本地 `install.mjs` 方式二选一即可；如果两种同时开启，Codex 会把钩子各执行一遍。

安装完成后：

1. 打开 ChatGPT 桌面端 **设置 → 钩子（Hooks）**（或在 Codex CLI 中运行 `/hooks`），将新增的 3 条 `model-rules.mjs` 钩子点击 **信任**。
2. 如果你此前把文件链接、`Long-Running Task Progress`、`File Editing` 写在了全局 `~/.codex/AGENTS.md` 里，建议删掉重复段落，避免非 GPT 模型收到两份规则、GPT 模型白耗 token。

## 自定义文案

脚本与提示词文案是拆开的：

- **用户层安装**：直接编辑 `~/.codex/hooks/` 下的 3 个 `.md` 文件即可，无需改动脚本。
- **插件方式安装**：修改仓库中的 `hooks/*.md` 并推送后更新插件，或直接 fork 本仓库改成自己的文案。

## 运行测试

```bash
node --test test/model-rules.test.mjs
```
