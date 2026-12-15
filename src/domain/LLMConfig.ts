export const VALID_LLM_PROVIDERS = ['openai', 'anthropic', 'google', 'deepseek', 'github-copilot'] as const;

export type LLMProviderType = (typeof VALID_LLM_PROVIDERS)[number];

export function isValidLLMProvider(value: unknown): value is LLMProviderType {
    return typeof value === 'string' && (VALID_LLM_PROVIDERS as readonly string[]).includes(value);
}

export interface LLMConfig {
    provider: LLMProviderType;
    apiKey?: string;
    model?: string;
}