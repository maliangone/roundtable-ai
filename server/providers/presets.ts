import type { PresetDefinition, ProviderProtocol } from "../types.ts";

export const PROVIDER_PRESETS: PresetDefinition[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    protocol: "openai-responses",
    protocols: ["openai-responses", "openai-chat"],
    baseUrl: "https://api.openai.com/v1",
    supportsNativeSearch: true,
    keysUrl: "https://platform.openai.com/api-keys",
    note: "支持 Responses API 原生 web_search 联网",
    models: ["gpt-5.4", "gpt-5.2", "gpt-4.1", "o3", "o4-mini", "gpt-4o"],
    defaultModel: "gpt-5.4",
  },
  {
    id: "anthropic",
    name: "Anthropic (Claude)",
    shortName: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    supportsNativeSearch: true,
    keysUrl: "https://console.anthropic.com/settings/keys",
    note: "支持 Messages API 原生 web_search_20250305",
    models: [
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-haiku-5-5",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5-20251001",
    ],
    defaultModel: "claude-opus-5-5",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    protocol: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    supportsNativeSearch: true,
    keysUrl: "https://aistudio.google.com/apikey",
    note: "支持原生 Google Search Grounding 联网与引用",
    models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.0-flash"],
    defaultModel: "gemini-2.5-pro",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    protocol: "openai-chat",
    baseUrl: "https://api.deepseek.com/v1",
    supportsNativeSearch: false,
    keysUrl: "https://platform.deepseek.com/api_keys",
    note: "自动启用本地联网搜索工具（Function Calling）",
    models: ["deepseek-chat", "deepseek-reasoner"],
    defaultModel: "deepseek-chat",
  },
  {
    id: "kimi",
    name: "Kimi (Moonshot)",
    shortName: "Kimi",
    protocol: "openai-chat",
    baseUrl: "https://api.moonshot.cn/v1",
    supportsNativeSearch: false,
    keysUrl: "https://platform.moonshot.cn/console/api-keys",
    note: "月之暗面开放平台，自动使用本地搜索工具",
    models: ["kimi-k2-0905-preview", "moonshot-v1-128k", "moonshot-v1-32k"],
    defaultModel: "kimi-k2-0905-preview",
  },
  {
    id: "glm",
    name: "GLM (智谱 AI)",
    shortName: "GLM",
    protocol: "openai-chat",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    supportsNativeSearch: false,
    keysUrl: "https://open.bigmodel.cn/usercenter/apikeys",
    note: "智谱开放平台，支持 OpenAI 兼容协议",
    models: ["glm-4.6", "glm-4.5", "glm-4-plus", "glm-4-flash"],
    defaultModel: "glm-4.6",
  },
  {
    id: "qwen",
    name: "Qwen (阿里云百炼)",
    shortName: "Qwen",
    protocol: "openai-chat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    supportsNativeSearch: false,
    keysUrl: "https://bailian.console.aliyun.com/",
    note: "通义千问 OpenAI 兼容模式",
    models: ["qwen3-max", "qwen-max", "qwen-plus", "qwen-turbo"],
    defaultModel: "qwen-max",
  },
  {
    id: "volcengine",
    name: "火山方舟 (Ark)",
    shortName: "Ark",
    protocol: "openai-chat",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    supportsNativeSearch: false,
    keysUrl: "https://console.volcengine.com/ark",
    note: "填写推理接入点 ID 或平台模型名",
    models: ["doubao-seed-1-6-250615", "deepseek-v3-250324", "deepseek-r1-250528"],
    defaultModel: "doubao-seed-1-6-250615",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    shortName: "OpenRouter",
    protocol: "openai-chat",
    baseUrl: "https://openrouter.ai/api/v1",
    supportsNativeSearch: false,
    keysUrl: "https://openrouter.ai/keys",
    note: "一个 Key 聚合全球主流模型，自动拉取 /models",
    models: [
      "anthropic/claude-sonnet-4.6",
      "openai/gpt-5.4",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-r1",
    ],
    defaultModel: "anthropic/claude-sonnet-4.6",
  },
  {
    id: "ollama",
    name: "Ollama (本地)",
    shortName: "Ollama",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:11434/v1",
    supportsNativeSearch: false,
    noKey: true,
    note: "无需 API Key，连接本机 Ollama 服务",
    models: ["qwen3:8b", "llama3.3:latest", "deepseek-r1:8b"],
    defaultModel: "qwen3:8b",
  },
  {
    id: "lmstudio",
    name: "LM Studio (本地)",
    shortName: "LM Studio",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:1234/v1",
    supportsNativeSearch: false,
    noKey: true,
    note: "无需 API Key，连接本机 LM Studio 服务",
    models: ["local-model"],
    defaultModel: "local-model",
  },
  {
    id: "magpie",
    name: "Magpie 本地网关",
    shortName: "Magpie",
    protocol: "openai-chat",
    baseUrl: "http://127.0.0.1:3425/v1",
    supportsNativeSearch: false,
    defaultKey: "magpie",
    note: "直接复用本机 Magpie 网关池里的所有订阅与模型",
    models: [],
    defaultModel: "",
  },
  {
    id: "custom",
    name: "自定义中转 / 接口",
    shortName: "自定义",
    protocol: "openai-chat",
    protocols: ["openai-chat", "openai-responses", "anthropic", "gemini"],
    baseUrl: "",
    supportsNativeSearch: false,
    note: "支持任意 OpenAI / Responses / Anthropic / Gemini 兼容地址",
    models: [],
    defaultModel: "",
  },
];

export function getPresetById(id: string | null | undefined): PresetDefinition | undefined {
  if (!id) return undefined;
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

export function protocolSupportsNativeSearch(
  protocol: ProviderProtocol,
  presetId: string | null | undefined
): boolean {
  if (
    protocol === "claude-cli" ||
    protocol === "codex-cli" ||
    protocol === "antigravity-cli" ||
    protocol === "gemini-cli"
  ) {
    return true;
  }
  const preset = getPresetById(presetId);
  if (preset) return preset.supportsNativeSearch;
  return protocol === "openai-responses" || protocol === "anthropic" || protocol === "gemini";
}
