export type LLMProviderType = 'openai' | 'anthropic' | 'google' | 'deepseek' | 'github-copilot';

export interface LLMConfig {
    provider: LLMProviderType;
    apiKey?: string;
    model?: string;
}