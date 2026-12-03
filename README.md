# codex-whisper

Give every model in Codex its own voice and reflexes — modular lifecycle hooks with dynamic `<prefix>-persona.md` matching for non-GPT models, plus an optional zero-copy GPT-only bridge for upstream [NB-Corp/gpt-with-taste](https://github.com/NB-Corp/gpt-with-taste).

面向 Codex / ChatGPT 桌面端的按模型分流 Hook 插件市场：核心插件负责非 GPT 模型的共享规则与按文件名动态匹配的模型人设；另提供一个**完全可选、零搬运**的桥接插件，只对 OpenAI GPT 模型调用本机安装的官方 [GPT with Taste](https://github.com/NB-Corp/gpt-with-taste)，本仓库不复制任何第三方提示词

## 包含的两个插件（可按需单装）

| 插件 | 定位 | 适用模型 | 说明 |
| --- | --- | --- | --- |
| `codex-whisper` | 核心插件（推荐） | 非 GPT 模型（`gemini-*`、`claude-*`、`deepseek-*` 等） | 合并注入 `non-gpt.md`（文件链接 + 长任务进度 + `apply_patch` 编辑规则），并按 `<prefix>-persona.md` 动态加载人设 |
| `codex-whisper-gpt-taste` | 可选桥接插件 | 仅 OpenAI 原生模型（`gpt-*`、`codex-*`、`o1`/`o3`/`o4` 等） | 不内置第三方提示词，首次触发自动从官方上游浅克隆到 `~/.codex/gpt-with-taste`，仅在 GPT 模型下委托调用；非 GPT 模型零注入、零阻塞 |

## 分流细节

| 模型族                                                   | `SessionStart`（开新对话 / 恢复 / 压缩）                                | `UserPromptSubmit`（每轮发消息） | `SubagentStart`（子代理）     |
| -------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------- | ----------------------------- |
| **OpenAI 原生**（`gpt-*`、`codex-*`、`o1`/`o3`/`o4` 等） | 核心插件跳过；若装了可选桥接插件则自动拉取（如缺失）并加载上游 `main.md` | 若启用桥接则委托上游 `steer.mjs` | 若启用桥接则加载 `sub.md` + 上游 `sub-steer` |
| **Gemini**（`gemini-*`）                                 | 注入 `shared/non-gpt.md` + 命中的 `personas/gemini*-persona.md`         | 仅追加命中的人设                 | 仅注入 `shared/non-gpt.md`    |
| **DeepSeek / Claude 等其他非 GPT**                       | 注入 `shared/non-gpt.md` + 命中的 `personas/<prefix>-persona.md`（如有） | 若命中人设则追加，否则跳过       | 仅注入 `shared/non-gpt.md`    |

## 动态人设命名约定（`<prefix>-persona.md`）

`codex-whisper` 不把模型名写死在代码里，只要按 `<prefix>-persona.md` 命名放入 `~/.codex/codex-whisper/personas/` 目录，就会按**模型名前缀（不区分大小写，自动兼容 `google/gemini-2.5-pro` 这类带提供商前缀的模型名）**自动匹配：

- `gemini-persona.md` → 匹配所有 `gemini` 开头的模型（如 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`）
- `deepseek-persona.md` → 匹配所有 `deepseek` 开头的模型（如 `deepseek-v4.1-flash`、`deepseek-r1`）
- `claude-persona.md` → 匹配所有 `claude` 开头的模型（如 `claude-opus-5-5`、`claude-sonnet-5-5`）
- `gemini-4-neon-persona.md` → 比 `gemini-persona.md` 更具体，同时存在时优先匹配**前缀最长**的那一份
- 直接删掉对应的 `*-persona.md`（或放空文件）→ 关闭该前缀的人设，不会回退到隐藏缓存

## 目录结构

```text
codex-whisper/
├── .agents/plugins/marketplace.json               # 双插件市场清单
├── plugins/
│   ├── codex-whisper/                             # 核心插件（非 GPT 规则 + 动态人设）
│   │   ├── .codex-plugin/plugin.json
│   │   ├── assets/                                # 靛蓝声波图标（icon.png / logo.png）
│   │   ├── hooks/
│   │   │   ├── hooks.json
│   │   │   └── scripts/
│   │   │       ├── model-rules.mjs
│   │   │       └── lib/model-match.mjs
│   │   └── prompts/                               # 默认模板（首次运行时自动初始化到 ~/.codex/codex-whisper/）
│   │       ├── shared/non-gpt.md                  # 合并后的非 GPT 通用规则
│   │       └── personas/gemini-persona.md         # 默认 Gemini 人设示例
│   └── codex-whisper-gpt-taste/                   # 可选桥接插件（不含第三方提示词）
│       ├── .codex-plugin/plugin.json
│       ├── assets/                                # 暖金钢笔图标（icon.png / logo.png）
│       └── hooks/
│           ├── hooks.json
│           └── scripts/
│               ├── gpt-taste-bridge.mjs           # 仅在 GPT 模型下委托本机官方 gpt-with-taste
│               └── lib/model-match.mjs
├── install.mjs                                    # 可选的本地用户层安装脚本
├── test/model-rules.test.mjs
└── LICENSE
```

## 安装与使用

需要 Node.js 18+（建议 Node 20+）

### 方式一：通过 Codex 插件市场安装（推荐）

```bash
# 1. 添加插件市场
codex plugin marketplace add https://github.com/JaxsonWang/codex-whisper.git

# 2. 安装核心插件（非 GPT 规则 + 动态人设）
codex plugin add codex-whisper@codex-whisper
```

如果你还想**可选开启**仅限 GPT 模型的 [GPT with Taste](https://github.com/NB-Corp/gpt-with-taste)：

```bash
# 3. 直接安装轻量 GPT-only 桥接插件（无需手动 clone）
codex plugin add codex-whisper-gpt-taste@codex-whisper
```

装完并信任钩子后，桥接插件在首次触发时会自动把官方 `NB-Corp/gpt-with-taste` 浅克隆到 `~/.codex/gpt-with-taste`（仓库本体依然零搬运）：
- **GPT 会话首次触发**：原子拉取并立刻生效，带跨进程锁、20 秒超时保护与失败 10 分钟冷却，断网也不会拖慢后续对话
- **非 GPT 会话首次 `SessionStart`**：直接零延迟返回，并在后台静默预热拉取，后续切到 GPT 模型即可秒开
- 支持通过环境变量微调：`GPT_WITH_TASTE_DIR`（指定已有目录）、`GPT_WITH_TASTE_REPO`（指定镜像地址）、`GPT_WITH_TASTE_AUTO_CLONE=0`（关闭自动拉取）

更新插件市场快照：

```bash
codex plugin marketplace upgrade codex-whisper
```

### 方式二：直接安装为本地用户层 Hook（分层目录）

```bash
# 仅安装核心模块（脚本装到 ~/.codex/hooks/codex-whisper/core/，默认提示词同步初始化到 ~/.codex/codex-whisper/）
node install.mjs

# 可选：自动拉取官方 NB-Corp/gpt-with-taste（若本机已有则直接复用）并启用 GPT-only 桥接
node install.mjs --with-gpt-taste

# 可选：指向本机自定义路径的 gpt-with-taste 克隆
node install.mjs --with-gpt-taste --gpt-taste-dir /path/to/gpt-with-taste

# 后续想移除可选桥接（不会删你的上游 gpt-with-taste 目录）
node install.mjs --without-gpt-taste
```

> 注意：插件方式与本地 `install.mjs` 方式二选一即可；启用 GPT-only 桥接后，建议移除 `~/.codex/config.toml` 里全局的 `model_instructions_file` 与旧的 `gpt-with-taste` 插件，避免 GPT 重复加载、非 GPT 被全局覆盖

安装完成后：

1. 打开 ChatGPT 桌面端 **设置 → 钩子（Hooks）**（或在 Codex CLI 中运行 `/hooks`），将新增的钩子点击 **信任**
2. 如果此前把文件链接、`Long-Running Task Progress`、`File Editing` 写在了全局 `~/.codex/AGENTS.md` 里，建议删掉重复段落，避免非 GPT 模型收到两份规则、GPT 模型白耗 token

## 自定义人设与共享规则（自动初始化，升级不丢失）

- **自动初始化**：通过插件市场安装后，只要首次触发钩子（无论当前是什么模型），就会自动把默认提示词初始化到 `~/.codex/codex-whisper/`；用 `node install.mjs` 安装时也会在安装阶段直接生成该目录（也可用环境变量 `CODEX_WHISPER_PROMPTS_DIR` 指定其他位置）
- **直接可见可改**：
  - `~/.codex/codex-whisper/personas/gemini-persona.md`（Gemini 默认人设，改完下轮立刻生效）
  - `~/.codex/codex-whisper/shared/non-gpt.md`（合并后的非 GPT 共享规则）
- **自由增删**：
  - 新增 `deepseek-persona.md` / `claude-persona.md` 即插即用
  - 直接删除 `gemini-persona.md` 即可关闭 Gemini 人设（不会偷偷回退到插件缓存）
  - 删掉整个 `~/.codex/codex-whisper/` 目录，下次对话会自动重置为默认模板

## 运行测试

```bash
node --test test/model-rules.test.mjs
```

## 协议

本项目采用 [MIT License](./LICENSE)；可选桥接模式面向用户自行从官方仓库安装的 [NB-Corp/gpt-with-taste](https://github.com/NB-Corp/gpt-with-taste)，本仓库不分发其提示词或源码
