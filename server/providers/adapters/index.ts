import { cliSessions } from "./cli-sessions.ts";
import type { ModelRunInput, ModelRunResult, ModelRunner } from "../../types.ts";
import { runAnthropic } from "./anthropic.ts";
import { runAntigravityCli } from "./antigravity-cli.ts";
import { runClaudeCli } from "./claude-cli.ts";
import { runCodexCli } from "./codex-cli.ts";
import { runGemini } from "./gemini.ts";
import { runGeminiCli } from "./gemini-cli.ts";
import { runOpenAIChat } from "./openai-chat.ts";
import { runOpenAIResponses } from "./openai-responses.ts";

export function runModel(input: ModelRunInput): Promise<ModelRunResult> {
  switch (input.provider.protocol) {
    case "claude-cli":
      return process.env.ROUNDTABLE_CLAUDE_RESUME === "1"
        ? cliSessions.run(input, runClaudeCli)
        : runClaudeCli(input);
    case "codex-cli":
      return process.env.ROUNDTABLE_CODEX_RESUME === "1"
        ? cliSessions.run(input, runCodexCli)
        : runCodexCli(input);
    case "antigravity-cli":
      return cliSessions.run(input, runAntigravityCli);
    case "gemini-cli":
      return runGeminiCli(input);
    case "openai-responses":
      return runOpenAIResponses(input);
    case "anthropic":
      return runAnthropic(input);
    case "gemini":
      return runGemini(input);
    case "openai-chat":
    default:
      return runOpenAIChat(input);
  }
}

export const defaultModelRunner: ModelRunner = runModel;
