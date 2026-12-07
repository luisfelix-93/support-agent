import type { LLMConfig } from "../../domain/LLMConfig.js";
import type { ILLMProvider } from "../../domain/ports/ILLMProvider.js";
import { AnthropicAdapter } from "./AnthropicAdapter.js";
import { CopilotAdapter } from "./CopilotAdapter.js";
import type { ICopilotTokenProvider } from "./CopilotTokenService.js";
import { GeminiAdapter } from "./GeminiAdapter.js";
import { OpenAIAdapter } from "./OpenAIAdapter.js";

export interface LLMFactoryOptions {
    workspaceId?: string;
    copilotTokenService?: ICopilotTokenProvider;
}

export class LLMFactory {
    private static copilotTokenService?: ICopilotTokenProvider;

    static configureCopilotTokenService(service: ICopilotTokenProvider): void {
        LLMFactory.copilotTokenService = service;
    }

    static resetCopilotTokenService(): void {
        LLMFactory.copilotTokenService = undefined;
    }

    static create(config: LLMConfig, options?: LLMFactoryOptions) : ILLMProvider {
        switch (config.provider) {
            case 'openai':
                return new OpenAIAdapter(config.apiKey ?? '', config.model || 'gpt-4o');
            case 'deepseek':
                return new OpenAIAdapter(
                    config.apiKey ?? '',
                    config.model || 'deepseek-chat',
                    'https://api.deepseek.com'
                );
            case 'anthropic':
                return new AnthropicAdapter(config.apiKey ?? '', config.model || 'claude-3-5-sonnet');
            case 'google':
                return new GeminiAdapter(config.apiKey ?? '', config.model || 'gemini-2.0-flash');
            case 'github-copilot': {
                const tokenService = options?.copilotTokenService ?? LLMFactory.copilotTokenService;
                const workspaceId = options?.workspaceId ?? config.apiKey;

                if (!tokenService) {
                    throw new Error('CopilotTokenService não configurado para o provedor github-copilot.');
                }
                if (!workspaceId || workspaceId.trim() === '') {
                    throw new Error('workspaceId é obrigatório para o provedor github-copilot.');
                }

                return new CopilotAdapter(workspaceId, config.model || 'gpt-4o', tokenService);
            }
            default:
                throw new Error(`Provedor LLM não suportado? ${config.provider}`)
        }
    }
}