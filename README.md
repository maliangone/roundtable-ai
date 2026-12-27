# Roundtable AI

![Version](https://img.shields.io/badge/version-v1.0.0-brightgreen) ![License](https://img.shields.io/badge/license-MIT-blue)

Local multi-model AI roundtable for **structured debate, web-grounded cross-examination, and honest consensus synthesis**.

[English](README.md) · [简体中文](README.zh-CN.md)
[Short chat, live map, speech credits and shared helpers, context audit (Chinese)](docs/studio.md)

---

Bring **2–10 seats** across Claude Code, Codex / ChatGPT, Antigravity CLI (`agy`), local gateways (Magpie / Ollama / LM Studio), or any OpenAI / Anthropic / Gemini-compatible API into one local studio. Choose **Standard Debate** (**Blind Opening → Anonymous Cross-Examination → Web Verification → Consensus Synthesis**) or **Quick Chat** (bounded sequential replies with a live **Chair Viewpoint Map**, **Speech Credits**, and **Best Debater** awards).

Inspired by [yetone/magpie](https://github.com/yetone/magpie)'s multi-protocol provider design and local subscription reuse. Built with **Bun + Hono + SQLite (`bun:sqlite`) + React 19 + Vite + Tailwind CSS v4** — local-first, zero cloud telemetry.

## Screenshots

### Debate View · Phase Tabs, Usage Stats & Consensus Report
> Navigate straight between **Conclusion | R1 | R2 | All** with fixed Phase Tabs, expand collapsible round accordions or the **Matrix** quick-jump table, and inspect real-time **API calls, input/output tokens, cache hit rate, and cost** per session and per model.

![Roundtable AI Debate View](docs/screenshots/debate-view.png)

### Quick Chat, Live Discussion Map & Best Debater
> Optional Chair mode maps every seat's latest public position by theme with support/challenge links, follow-up question insertion, 5-criterion speech credits (70% peer median + 30% chair), and tie-aware **Best Debater** awards.

![Roundtable AI Live Discussion Map and Best Debater](docs/screenshots/live-map.png)

### New Debate Composer · Standard & Quick Chat Modes
> Start in seconds with 2–10 seats, local brand icons & robot seat avatars, searchable models (e.g. `5.5` matches `claude-opus-5-5`, or any custom model ID), per-seat Reasoning Effort, **Self-Debate**, and 1-click **Switch to chat**. Constraints, project memory, search mode, Anonymous Display, Chair, Scoring, Shared Helper, and Context Audit live neatly inside **Advanced**.

![Roundtable AI New Debate Composer](docs/screenshots/composer.png)

### Project Knowledge Base · Shared Consensus Ledger (Scheme B)
> Maintain a single source of truth across sessions (`Active` / `Open Dispute` / `Superseded`), a URL-deduplicated Evidence Pool, and overwrite-only per-model watchlists (≤5 items) to prevent context explosion and cross-contamination.

![Roundtable AI Project Knowledge Base](docs/screenshots/project-kb.png)

## Key Features

- **Local CLI Subscription Reuse (Zero API Key Copy)**
  - Auto-discovers installed & signed-in **Claude Code** (`claude`), **Codex / ChatGPT** (`codex`), and **Antigravity CLI** (`agy`).
  - Public seats reuse Antigravity streams on demand. The pool holds up to **10** seat sessions per server process and expires them after ten idle minutes. Private chair chats, helpers and retries run separately.
  - Claude Code and Codex start a new process per turn without saving sessions by default. Set `ROUNDTABLE_CLAUDE_RESUME=1` or `ROUNDTABLE_CODEX_RESUME=1` before starting the server to resume that CLI’s public seats by explicit session ID. Resumed CLI seats receive bounded incremental peer context (up to 16,000 UTF-16 code units) and rebuild from public history on context loss. Each enabled CLI stores transcripts under its own retention policy; pool expiry does not erase those files.
  - Reads live local model caches (`~/.claude.json`, `~/.codex/models_cache.json`, `agy models`) including per-model supported reasoning effort levels.
  - One-click **Magpie** local gateway detection (`http://127.0.0.1:3425/v1`) and **13 API presets** (OpenAI Responses/Chat, Anthropic, Google Gemini, DeepSeek with `deepseek-flash` & `deepseek-v4-pro`, Kimi, GLM, Qwen, Volcengine Ark, OpenRouter, Ollama, LM Studio, and Custom).
- **Reusable Discussion Groups & Shared Defaults**
  - Save up to **5 named discussion groups** shared across projects, invoke them with a leading `@group` mention in the topic (preserving literal `@` topics and manual edits), and set a default group per project.
  - Configure shared **Settings → Discussion** defaults (mode, max rounds, web search, chair, scoring, anonymous review/display, quick-chat seat effort, and project memory). Groups and per-discussion overrides take precedence; plaintext prompt audit always stays opt-in per session.
- **Structured Debate & Anti-Sycophancy Engine**
  - **Blind Opening (Round 1)**: all seats answer in parallel without seeing peers, eliminating anchoring bias.
  - **Anonymous Critique (Round 2+)**: optional anonymized labels (`Proposal A`–`Proposal J`) force models to evaluate logic & evidence rather than brand name.
  - **Strict Convergence**: declares consensus only when ≥ 2 participants explicitly agree with zero open disagreements and zero failed turns. If a debate ends with unresolved disputes, it honestly presents both agreed points and trade-offs.
  - **Flexible 2–10 Seats & Solo Self-Debate**: run multiple seats from the same provider with different models, reasoning levels, or role lenses (e.g. *Red-Team Critic*), plus a 1-click **Solo Self-Debate** preset.
  - **Resilience**: retry any single failed turn in place; if the original synthesizer's provider failed every round, synthesis automatically falls back to a working participant.
  - **Human Moderator Interjection & Chair Follow-Up**: steer any round with new constraints or vetoes and continue debating, or ask follow-up questions via **Chair Auto** / **Ask Chair 1:1** (isolated from panel history).
- **Per-Model Reasoning Effort & Searchable Model Combobox**
  - Configure `reasoningEffort` (`low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `persistent`) per participant and per synthesizer, mapped cleanly to CLI flags (`--effort`, `-c model_reasoning_effort`) and HTTP APIs (`reasoning.effort`, `reasoning_effort`, `thinking.budget_tokens`, `thinkingConfig`). Fixed-budget models automatically hide the selector.
  - Type-to-filter model combobox across Composer, Debate header, and Settings (supports multi-token search, `.`/`-` normalization, custom model IDs, and clear **Default** badges).
- **Native-First + Local Fallback Web Search**
  - Prefers native web search when supported (`WebSearch`/`WebFetch`, Codex `--search`, Antigravity native tools, OpenAI Responses `web_search`, Anthropic `web_search_20250305`, Gemini `google_search`, and official DeepSeek `deepseek-flash` `deepseek_web_search` / `deepseek_read_url`).
  - Automatically falls back to local Function Calling (`web_search` + SSRF-safe `fetch_webpage`) via **DuckDuckGo** (keyless default), **Tavily**, **Brave Search**, **Exa**, self-hosted **SearXNG**, or opt-in **DeepSeek Search** (billed via DeepSeek Search API, with same-round / same-account / same-query deduplication).
- **Bilingual (`中 | EN`) & Theme (`Light | System | Dark`)**
  - Switch between Chinese and English right from the sidebar toggle; UI labels, debate prompts, stance tracking, and exported Markdown reports follow the selected language.
  - Warm alabaster light theme and warm charcoal dark theme with **System** auto-follow and zero-flash startup persistence.
- **Project Memory & Markdown Files (Anti-Explosion)**
  - **Consensus Ledger**: shared `active` / `open_dispute` / `superseded` decisions extracted from debates or edited manually (manual edits are protected from overwrite).
  - **Shared Evidence Pool**: URL-deduplicated citations across all models in a project, exportable as Markdown.
  - **Model Watchlists**: compact overwrite-only cards (≤5 open doubts per model) with no duplicated facts.
  - **Markdown Files & Research Notes**: browse memory-enabled public replies and standalone notes grouped by model (or anonymous label) inside **Project Knowledge Base → Markdown Files**. When project memory is enabled, models can also save standalone notes via `HELPER:markdown <title>` (up to 24,000 UTF-16 units) and recall their own latest 3 notes from prior debates in the same project via `HELPER:history N1`—no shared helper required.
- **Phase Tabs, Quick-Jump Matrix & Collapsible Folding**
  - Fixed top phase bar (`Conclusion | R1 | R2 | … | All`) auto-lands on **Conclusion** for completed debates and auto-focuses streaming synthesis live.
  - Collapsible topic strip, foldable individual model cards (keeping stance summary & token footprint visible), collapsible round accordions with **Expand/Collapse all**, and a toggleable **Matrix** table with a **Conclusion** column for one-click jumping.
- **Session Usage, Token, Cache Hit Rate & Cost Analytics**
  - Captures API calls, input/output tokens, cache read/write tokens, reasoning/thinking tokens, and reported USD cost across local CLIs (Claude Code, Codex, Antigravity CLI, Gemini CLI) and HTTP APIs (OpenAI Chat/Responses, Anthropic, Gemini).
  - Shows reference **estimated USD cost** (clearly labeled as reported, estimated, or mixed) when providers do not report cost, and normalizes Anthropic vs. OpenAI/Gemini input-token accounting so **cache hit rate** (`cached / total input`) stays consistent across providers.
- **Quick Chat, Chair Viewpoint Map & Best Debater Scoring**
  - Bounded sequential **Quick Chat** (up to 6 turns & ≤200 chars per reply, live `@seat` interjections, pause/continue without fake user turns, optional per-seat reasoning effort).
  - Optional round-by-round **Chair Viewpoint Map** grouping positions by theme with support/challenge links, jump-to-speech, and one-click follow-up prompt insertion.
  - 5-dimension rubric scoring (evidence, logic, relevance, actionability, insight; 70% peer median + 30% chair) with tie-aware **Best Debater** awards shown in UI and Markdown export. Long scored replies are preserved in full without character-count truncation (subject to provider/model token limits; see [docs/studio.md](docs/studio.md)).
- **Shared On-Demand Helpers & Bounded Context**
  - Optional `HELPER:search / compute / review` delegation across local CLIs (auto fallback `Codex → Claude Code → Agy` or pinned provider), plus optional pinned official **DeepSeek (`deepseek-flash`)** helper (opt-in API billing; never used in automatic CLI failover), same-round deduplication, and title-only task directory (`HELPER:reuse` / `HELPER:wait`).
  - Deterministic context compaction, stable prompt prefixes for better cache efficiency, and opt-in plaintext prompt audit (collapsed & guarded when Anonymous Display is enabled).
- **Anonymous Display, Local Brand Icons, Mobile & Read Aloud**
  - **Hide Identities** (Anonymous Display) masks brand, model name, raw errors, and call details across the UI, `/calls` API, and Markdown export while auto-enabling anonymous reviews.
  - 17 bundled local brand SVGs (`public/brands/`, zero external requests), 4 fallback icons (`unknown`, `anonymous`, `local`, `custom`), and 10 original robot seat avatars.
  - Responsive phone layout with SSE streaming headers hardened against proxy buffering, plus built-in browser **Read Aloud** speech synthesis.
- **History Management, Copy, Versioned Synthesis & Export**
  - Touch-friendly `⋯` menu on sidebar history items to **rename** (preserving original topic), **pin / unpin**, **export Markdown**, and **confirm deletion** (removes turns, syntheses, and audit records).
  - One-click **Copy** and **Download .md** on completed model replies, chair replies, and syntheses.
  - Re-synthesize any debate with **any** enabled model (not limited to participants) while keeping versioned history (`v1`, `v2`, …), and export the full transcript + trajectory matrix as Markdown.

## Quick Start

### Windows (Zero-Terminal Launcher)

Open the project folder in Explorer and double-click:
- **`start-roundtable.vbs`** — starts the server silently in the background and opens `http://127.0.0.1:3847` in your default browser (with error dialog & `data/launch.log` diagnostics if anything fails).
- **`create-shortcut.vbs`** — creates a **Roundtable AI** desktop shortcut.
- **`stop-roundtable.vbs`** — cleanly stops the local server (or use **Quit → Confirm** inside the app sidebar).
- **`start-roundtable-debug.bat`** — optional console launcher for live logs.

### CLI (Windows / macOS / Linux)

```bash
# Install dependencies (requires Bun)
bun install

# Development mode (backend :3847 + Vite :5173)
bun run dev

# Production build and single-port start (http://127.0.0.1:3847)
bun run build
bun run start
```

## Development & Tests

```bash
bun run typecheck   # TypeScript strict check
bun test            # Unit & integration tests (server/__tests__/)
bun run build       # Build frontend bundle into dist/
```

## Privacy & Security

- Binds strictly to `127.0.0.1:3847` with local `Host` / `Origin` / `Sec-Fetch-Site` checks on mutating API routes.
- Shutdown endpoint enforces a per-run local token (`X-AI-Forum-Token`).
- API keys are stored only in local SQLite (`data/ai-forum.db`, gitignored) and returned to the frontend masked.
- Changing an API provider's effective origin automatically clears the stored key unless explicitly confirmed.
- Local CLI subscriptions invoke official binaries directly without exposing OAuth tokens to the UI.
- Local `fetch_webpage` enforces SSRF protection blocking loopback, private IP ranges, hex IPv4-mapped IPv6, and link-local hosts.

## License

Licensed under the [MIT License](LICENSE). Bundled brand icons from [Lobe Icons](https://github.com/lobehub/lobe-icons) are distributed under [public/brands/LICENSE.txt](public/brands/LICENSE.txt).
