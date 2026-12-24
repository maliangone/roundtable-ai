# Roundtable AI

Local multi-model AI roundtable for **structured debate, web-grounded cross-examination, and honest consensus synthesis**.

[English](README.md) · [简体中文](README.zh-CN.md)
[Short chat, live positions, optional chair and Codex helper, context audit (Chinese)](docs/studio.md)

---

Bring **2–10 seats** across Claude Code, Codex / ChatGPT, Antigravity CLI (`agy`), local gateways (Magpie / Ollama / LM Studio), or any OpenAI / Anthropic / Gemini-compatible API into one local studio. Every seat runs **Round 1 Blind Opening → Round 2+ Anonymous Cross-Examination → Live Web Verification → Synthesis Report**.

Inspired by [yetone/magpie](https://github.com/yetone/magpie)'s multi-protocol provider design and local subscription reuse. Built with **Bun + Hono + SQLite (`bun:sqlite`) + React 19 + Vite + Tailwind CSS v4** — local-first, zero cloud telemetry.

## Screenshots

### Debate View · Phase Tabs, Usage Stats & Consensus Report
> Navigate straight between **Conclusion | R1 | R2 | All** with fixed Phase Tabs, expand collapsible round accordions or the **Matrix** quick-jump table, and inspect real-time **API calls, input/output tokens, cache hit rate, and cost** per session and per model.

![Roundtable AI Debate View](docs/screenshots/debate-view.png)

### New Debate Composer · Minimal Defaults & Collapsible Advanced Settings
> Start a debate in seconds with 2–10 seats, searchable models (e.g. `5.5` matches `claude-opus-5-5`, or any custom model ID), per-seat Reasoning Effort, and 1-click **Self-Debate**. Constraints, project memory, search mode, rounds, roles, and judge override live neatly inside **Advanced**.

![Roundtable AI New Debate Composer](docs/screenshots/composer.png)

### Project Knowledge Base · Shared Consensus Ledger (Scheme B)
> Maintain a single source of truth across sessions (`Active` / `Open Dispute` / `Superseded`), a URL-deduplicated Evidence Pool, and overwrite-only per-model watchlists (≤5 items) to prevent context explosion and cross-contamination.

![Roundtable AI Project Knowledge Base](docs/screenshots/project-kb.png)

## Key Features

- **Local CLI Subscription Reuse (Zero API Key Copy)**
  - Auto-discovers installed & signed-in **Claude Code** (`claude`), **Codex / ChatGPT** (`codex`), and **Antigravity CLI** (`agy`).
  - Reads live local model caches (`~/.claude.json`, `~/.codex/models_cache.json`, `agy models`) including per-model supported reasoning effort levels.
  - One-click **Magpie** local gateway detection (`http://127.0.0.1:3425/v1`) and **13 API presets** (OpenAI Responses/Chat, Anthropic, Google Gemini, DeepSeek, Kimi, GLM, Qwen, Volcengine Ark, OpenRouter, Ollama, LM Studio, and Custom).
- **Structured Debate & Anti-Sycophancy Engine**
  - **Blind Opening (Round 1)**: all seats answer in parallel without seeing peers, eliminating anchoring bias.
  - **Anonymous Critique (Round 2+)**: optional anonymized labels (`Proposal A`–`Proposal J`) force models to evaluate logic & evidence rather than brand name.
  - **Strict Convergence**: declares consensus only when ≥ 2 participants explicitly agree with zero open disagreements and zero failed turns. If a debate ends with unresolved disputes, it honestly presents both agreed points and trade-offs.
  - **Flexible 2–10 Seats & Solo Self-Debate**: run multiple seats from the same provider with different models, reasoning levels, or role lenses (e.g. *Red-Team Critic*), plus a 1-click **Solo Self-Debate** preset.
  - **Resilience**: retry any single failed turn in place; if the original synthesizer's provider failed every round, synthesis automatically falls back to a working participant.
  - **Human Moderator Interjection**: steer any round with new constraints or vetoes and continue debating.
- **Per-Model Reasoning Effort & Searchable Model Combobox**
  - Configure `reasoningEffort` (`low` / `medium` / `high` / `xhigh` / `max` / `ultra` / `persistent`) per participant and per synthesizer, mapped cleanly to CLI flags (`--effort`, `-c model_reasoning_effort`) and HTTP APIs (`reasoning.effort`, `reasoning_effort`, `thinking.budget_tokens`, `thinkingConfig`). Fixed-budget models automatically hide the selector.
  - Type-to-filter model combobox across Composer, Debate header, and Settings (supports multi-token search, `.`/`-` normalization, custom model IDs, and clear **Default** badges).
- **Native-First + Local Fallback Web Search**
  - Prefers native web search when supported (`WebSearch`/`WebFetch`, Codex `--search`, Antigravity native tools, OpenAI Responses `web_search`, Anthropic `web_search_20250305`, Gemini `google_search`).
  - Automatically falls back to local Function Calling (`web_search` + SSRF-safe `fetch_webpage`) via **DuckDuckGo** (keyless default), **Tavily**, **Brave Search**, **Exa**, or self-hosted **SearXNG**.
- **Bilingual (`中 | EN`) & Theme (`Light | System | Dark`)**
  - Switch between Chinese and English right from the sidebar toggle; UI labels, debate prompts, stance tracking, and exported Markdown reports follow the selected language.
  - Warm alabaster light theme and warm charcoal dark theme with **System** auto-follow and zero-flash startup persistence.
- **Project Memory (Anti-Explosion)**
  - **Consensus Ledger**: shared `active` / `open_dispute` / `superseded` decisions extracted from debates or edited manually (manual edits are protected from overwrite).
  - **Shared Evidence Pool**: URL-deduplicated citations across all models in a project.
  - **Model Watchlists**: compact overwrite-only cards (≤5 open doubts per model) with no duplicated facts.
- **Phase Tabs, Quick-Jump Matrix & Collapsible Folding**
  - Fixed top phase bar (`Conclusion | R1 | R2 | … | All`) auto-lands on **Conclusion** for completed debates and auto-focuses streaming synthesis live.
  - Collapsible topic strip, foldable individual model cards (keeping stance summary & token footprint visible), collapsible round accordions with **Expand/Collapse all**, and a toggleable **Matrix** table with a **Conclusion** column for one-click jumping.
- **Session Usage, Token & Cache Hit Rate Analytics**
  - Captures API calls, input/output tokens, cache read/write tokens, reasoning/thinking tokens, and reported USD cost across local CLIs (Claude Code, Codex, Antigravity CLI, Gemini CLI) and HTTP APIs (OpenAI Chat/Responses, Anthropic, Gemini).
  - Normalizes Anthropic vs. OpenAI/Gemini input-token accounting so **cache hit rate** (`cached / total input`) is consistent across providers, with a live summary pill, expandable KPI & per-model breakdown panel, and Markdown export stats.
- **Versioned Synthesis & Export**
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
bun test            # Unit & integration tests (80 tests across 13 files)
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

Licensed under the [MIT License](LICENSE).
