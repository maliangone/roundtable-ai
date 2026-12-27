# Roundtable AI

![Version](https://img.shields.io/badge/version-v1.0.0-brightgreen) ![License](https://img.shields.io/badge/license-MIT-blue)

本地多模型 AI 圆桌辩论工具：**结构化盲答 → 匿名交叉质询 → 自主联网核验 → 诚实共识输出**。

[English](README.md) · [简体中文](README.zh-CN.md)
[快聊、实时观点图、发言评分与共享小兵、上下文审计](docs/studio.md)

---

把 **2–10 个席位**（Claude Code、Codex / ChatGPT、Antigravity CLI `agy`、Magpie / Ollama / LM Studio，或任意 OpenAI / Anthropic / Gemini 兼容 API）拉进同一个本地讨论组。支持**普通辩论**（盲答 → 匿名交叉质询 → 联网核验 → 共识输出）与**快聊模式**（限额接龙 + 主持**实时观点图** + 发言评分与**最佳辩手**）。全部数据存储在本地 SQLite，无云端上报。

参考 [yetone/magpie](https://github.com/yetone/magpie) 的多协议接入与本机订阅复用思路，使用 **Bun + Hono + SQLite (`bun:sqlite`) + React 19 + Vite + Tailwind CSS v4** 构建。

## 界面预览

### 辩论视图 · 阶段 Tab、用量统计与共识报告
> 顶部固定 **最终结论 | 第 1 轮 | 第 2 轮 | 全部** Tab 栏，随时一键切换或折叠任意卡片/轮次；右侧常驻会话统计胶囊，点击展开 **API 调用、输入/输出 Token、缓存命中率进度条与分模型花费明细**，也能随时打开 **轨迹** 矩阵直达任意回合。

![Roundtable AI 辩论视图](docs/screenshots/debate-view.png)

### 快聊模式 · 实时观点图与最佳辩手
> 主持自动按主题归组各席最新公开观点、标注支持/质疑连线并给出下一问（可一键填入输入框）；按五维评分（同行中位数 70% + 主持 30%）评选**最佳辩手**。

![Roundtable AI 实时观点图与最佳辩手](docs/screenshots/live-map.png)

### 发起讨论 · 普通辩论与快聊模式
> 默认展示议题、4 个快速模板、2–10 席位（本地品牌图标 + 机器人席位头像、输入实时搜索、独立 Reasoning 档位、一键「左右互搏」与「切换到快聊」）；背景约束、项目绑定、匿名展示、主持、评分、共享小兵与上下文审计全部收纳进 **高级设置** 抽屉。

![Roundtable AI 发起讨论](docs/screenshots/composer.png)

### 项目知识库 · 共享共识账本（方案 B）
> 跨 Session 维护唯一事实来源（`生效中` / `悬而未决` / `已推翻`）、按 URL 全局去重的共享证据池，以及每个模型 ≤5 条的覆写制关注卡，避免多模型之间相互抄写导致上下文爆炸与污染。

![Roundtable AI 项目知识库](docs/screenshots/project-kb.png)

## 核心特性

- **本机订阅免密复用**
  - 自动发现并接入本机已登录的 **Claude Code** (`claude`)、**Codex / ChatGPT** (`codex`) 与 **Antigravity CLI** (`agy`)。
  - 公开席位按需复用 Antigravity 流式会话。会话池最多保留 **10 个**席位会话，空闲十分钟后回收。主持人私聊、小兵和重试各自独立运行。
  - Claude Code 和 Codex 默认每次发言启动新进程且不保存会话。启动服务前设置 `ROUNDTABLE_CLAUDE_RESUME=1` 或 `ROUNDTABLE_CODEX_RESUME=1`，可让对应 CLI 按明确的会话 ID 恢复公开席位的对话，并按需只补充上轮其他席位的公开发言（上限 16,000 个 UTF-16 代码单元），丢失上下文时自动从公开历史重建。启用后各 CLI 会按自身策略在本机保存记录，内存会话过期不会删除这些文件。
  - 动态读取本机缓存（`~/.claude.json`、`~/.codex/models_cache.json`、`agy models`）获取最新模型列表及各自支持的 Reasoning 档位。
  - 一键检测并接入本机 **Magpie** 网关 (`http://127.0.0.1:3425/v1`)，内置 **13 个 API 预设**（OpenAI Responses/Chat、Anthropic、Google Gemini、DeepSeek 默认 `deepseek-flash` / `deepseek-v4-pro`、Kimi、GLM、通义千问、火山方舟、OpenRouter、Ollama、LM Studio 及自定义中转站）。
- **可复用讨论组与全局讨论默认值**
  - 支持最多 **5 个命名讨论组**跨项目复用，议题开头用 `@组名` 直接调用（保留普通 `@` 文本与手动修改），并可为每个项目设置默认讨论组。
  - 在「设置 → 讨论」保存同一服务器共享的默认值（模式、最多轮数、联网搜索、主持、评分、匿名互评/展示、快聊沿用席位推理强度与项目记忆）；讨论组和本场临时修改优先，明文提示词审计始终需要逐场开启。
- **结构化辩论与防虚假共识**
  - **第 1 轮 · 独立盲答**：并行互不可见作答，消除锚定效应。
  - **第 2+ 轮 · 匿名交叉质询**：支持匿名代号（`方案 A`–`方案 J`），仅凭逻辑与证据互辩。
  - **严格共识判定**：仅当 ≥2 位参与者明确同意、零未决分歧且无失败回合时才判定达成共识；未收敛时诚实呈现共识部分与核心分歧。
  - **自由 2–10 席位与左右互搏**：允许同一供应商多开席位（不同模型、不同推理强度、不同角色视角），并提供一键「单模型左右互搏」预设。
  - **容错与回退**：支持单回合失败原地重试；若原定总结官所属供应商全程失败，会自动回退到唯一/首个成功的参会模型完成总结。
  - **人类主持人插话与主持追问**：任意轮结束后可补充约束或否决方向并继续下一轮，也支持通过「主持人调度 / 仅问主持人」发起追问对话（与正赛历史隔离）。
- **Reasoning 推理强度 & 可搜索模型下拉框**
  - 参会模型与总结官均支持独立设置 `low / medium / high / xhigh / max / ultra / persistent`，自动映射到各 CLI 参数与 HTTP API 字段，不支持时优雅降级并提示；固定预算模型自动隐藏选择器。
  - 全站模型选择器支持输入实时搜索（`.` 与 `-` 互通、多词匹配）、键盘导航、自定义模型 ID 与「默认」徽章，设置页顶部提供「当前默认模型总览」。
- **原生优先 + 本地回退联网搜索**
  - Claude Code、Codex、Antigravity CLI、OpenAI Responses、Anthropic、Gemini 以及官方 DeepSeek `deepseek-flash`（`deepseek_web_search` / `deepseek_read_url`）优先使用原生联网；不支持原生联网的模型自动回退到本地工具循环（`web_search` + 带 SSRF 防护的 `fetch_webpage`）。
  - 默认内置免 Key 的 DuckDuckGo，可切换 **Tavily / Brave Search / Exa / 自建 SearXNG / DeepSeek Search**（按 DeepSeek Search API 计费，同账户同轮同查询自动复用结果）。
- **项目记忆与 Markdown 文件**
  - 跨 Session 维护**共享共识账本**（`生效中` / `悬而未决` / `已推翻`）、按 URL 全局去重的**共享证据池**（支持导出 Markdown）和每模型 ≤5 条的**关注卡**。
  - 「项目知识库 → Markdown 文件」按模型（或匿名代号）集中查看已开启项目记忆的公开发言与独立研究笔记。开启项目记忆后，模型可按需通过 `HELPER:markdown 标题` 保存研究笔记（≤24,000 UTF-16 单元），并用 `HELPER:history N1` 读取同项目同模型最近 3 份笔记，无需配置共享小兵。
- **中英文双语（`中 | EN`）与深浅色主题（`浅色 | 系统 | 深色`）**
  - 侧边栏顶部一键切换中英文，界面文案、辩论 Prompt 与导出的 Markdown 报告同步切换。
  - 侧边栏底部支持浅色、深色与跟随系统三档主题切换（启动无闪烁、自动持久化）。
- **阶段 Tab 导航、快速跳转矩阵与多层折叠**
  - 固定顶部阶段栏（`最终结论 | 第 1 轮 | 第 2 轮 | … | 全部`），打开已完成讨论默认直达最终结论，总结生成时自动聚焦实时流。
  - 议题条、单张模型发言卡及「全部」视图下的每一轮均支持独立折叠/展开（附 `全部展开 / 全部折叠` 与 `跳至结论`）；演进轨迹矩阵新增 `结论` 列，点击任意单元格直达对应回合。
- **Session 调用、Token、缓存命中率与费用统计**
  - 全链路采集全部本地 CLI（Claude Code、Codex、Antigravity CLI、Gemini CLI）与 HTTP API（OpenAI Chat/Responses、Anthropic、Gemini）的调用次数、输入/输出 Token、缓存读写、推理 Token 与实报费用。
  - 供应商未返回费用时按参考公开 API 费率显示**估算费用**（区分实报、估算与混合来源），并统一归一化 Anthropic 与 OpenAI/Gemini 输入口径，保证缓存命中率可比准确。
- **快聊模式、主持观点图与最佳辩手评分**
  - 限额顺序**快聊**（每段最多 6 次发言尝试、正文 ≤200 字，支持 `@席位` 实时插话、提前暂停与手动继续，不伪造用户消息，可选沿用各席位推理强度）。
  - 可选主持模式按主题生成**实时观点图**（支持/质疑连线、点击跳回原文、一键填入追问），普通讨论默认折叠不遮挡顶部结论。
  - 五维评分（证据、逻辑、切题、可执行、主观启发性各 20%；同行中位数 70% + 主持 30%），页面与 Markdown 导出共享同一计算，缺评暂缓、同分并列；计分时不再按字数裁剪长回复正文（仍受服务商/模型令牌预算限制，详见 [docs/studio.md](docs/studio.md)）。
- **共享按需小兵与受控上下文**
  - 可选通过 `HELPER:search / compute / review` 将搜索、计算、独立复核委派给本机 CLI（支持固定一家或 `Codex → Claude Code → Agy` 自动回退），也支持在设置中手动指定官方 **DeepSeek (`deepseek-flash`)** 小兵（按 API 余额计费，不进入自动 CLI 回退），同轮去重并支持按编号复用公开任务目录（`HELPER:reuse` / `HELPER:wait`）。
  - 确定性上下文压缩、保持提示词前缀稳定以提升缓存命中率，支持按需开启明文提示词审计。
- **匿名展示、本地品牌图标、手机适配与朗读**
  - **匿名展示**自动开启匿名互评，并在讨论页、`/calls` 接口与 Markdown 导出中隐藏模型身份、品牌与原始错误详情。
  - 内置 17 个本地品牌 SVG（`public/brands/`，无外网请求）、4 个默认回退图标（`unknown / anonymous / local / custom`）与 10 个原创机器人席位头像。
  - 适配手机窄屏布局，优化 SSE 流式响应头以防代理缓冲，并支持浏览器原生语音合成**朗读**。
- **历史管理、复制、版本化总结与导出**
  - 侧栏历史记录右侧「⋯」菜单支持触控友好的**重命名**（保留原始议题）、**置顶 / 取消置顶**、**导出 Markdown** 和**确认删除**（级联清除发言、总结和审计记录）。
  - 每条完成的模型发言、主持人回复和总结都支持一键**复制**或**下载 `.md`**。
  - 可指定任意已启用模型（不限于参会者）生成多版本报告（`v1`, `v2`, …），支持导出含演进轨迹表的 Markdown。

## 快速启动

### Windows（免命令行双击启动）

在资源管理器中双击：
- **`start-roundtable.vbs`**：静默启动本地服务并自动打开浏览器 `http://127.0.0.1:3847`（异常时会弹窗并记录到 `data/launch.log`）
- **`create-shortcut.vbs`**：在桌面创建 **Roundtable AI** 快捷方式
- **`stop-roundtable.vbs`**：安全停止本地服务（也可在界面左下角点「退出 → 确认关闭」）
- **`start-roundtable-debug.bat`**：调试模式下查看实时日志

### 命令行

```bash
# 安装依赖（需要 Bun）
bun install

# 开发模式（后端 :3847 + 前端 :5173）
bun run dev

# 生产构建并单端口启动（http://127.0.0.1:3847）
bun run build
bun run start
```

## 开发与测试

```bash
bun run typecheck   # TypeScript 类型检查
bun test            # 单元与集成测试（server/__tests__/）
bun run build       # 构建前端产物到 dist/
```

## 隐私与安全

- 服务默认仅绑定 `127.0.0.1:3847`，对写操作校验本地 `Host` / `Origin` / `Sec-Fetch-Site`。
- 关闭接口要求一次性本地令牌（`X-AI-Forum-Token`）。
- API Key 仅存储在本地 `data/ai-forum.db`（已加入 `.gitignore`），前端永远只接收脱敏预览。
- 更换 API 服务商有效域名时会自动清空已存 Key，防止误发泄露。
- 本地网页抓取内置 SSRF 防护，屏蔽 loopback、内网段、十六进制 IPv4 映射 IPv6 与 link-local 地址。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。内置品牌 SVG 图标来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，遵循 [public/brands/LICENSE.txt](public/brands/LICENSE.txt)。
