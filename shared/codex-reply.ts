// Codex 0.179.0 offers message_user.request_user_input on fallback model metadata
// even with shell, plugins and MCP off. Only allow combinations checked on the wire.
export const CODEX_REPLY_VERSION = "codex-cli 0.179.0";
export const CODEX_REPLY_MODELS: readonly string[] = [
  "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-terra", "gpt-5.6-sol", "gpt-5.6-luna",
];
