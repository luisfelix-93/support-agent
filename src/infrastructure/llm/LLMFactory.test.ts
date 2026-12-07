import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LLMFactory } from './LLMFactory.js';
import { OpenAIAdapter } from './OpenAIAdapter.js';
import { AnthropicAdapter } from './AnthropicAdapter.js';
import { GeminiAdapter } from './GeminiAdapter.js';
import { CopilotAdapter } from './CopilotAdapter.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';

describe('LLMFactory', () => {
    const mockTokenService: ICopilotTokenProvider = {
        getCopilotToken: vi.fn(),
        invalidateToken: vi.fn(),
    };

    beforeEach(() => {
        LLMFactory.resetCopilotTokenService();
        vi.clearAllMocks();
    });

    afterEach(() => {
        LLMFactory.resetCopilotTokenService();
    });

    it('deve instanciar OpenAIAdapter, AnthropicAdapter e GeminiAdapter para os provedores padrão', () => {
        const openai = LLMFactory.create({ provider: 'openai', apiKey: 'sk-1', model: 'gpt-4o-mini' });
        expect(openai).toBeInstanceOf(OpenAIAdapter);
        expect(openai.providerName).toBe('openai');
        expect(openai.modelName).toBe('gpt-4o-mini');

        const deepseek = LLMFactory.create({ provider: 'deepseek', apiKey: 'sk-2' });
        expect(deepseek).toBeInstanceOf(OpenAIAdapter);
        expect(deepseek.providerName).toBe('deepseek');
        expect(deepseek.modelName).toBe('deepseek-chat');

        const anthropic = LLMFactory.create({ provider: 'anthropic', apiKey: 'sk-3' });
        expect(anthropic).toBeInstanceOf(AnthropicAdapter);

        const google = LLMFactory.create({ provider: 'google', apiKey: 'sk-4' });
        expect(google).toBeInstanceOf(GeminiAdapter);
    });

    it('deve instanciar CopilotAdapter usando copilotTokenService configurado globalmente e options.workspaceId', () => {
        LLMFactory.configureCopilotTokenService(mockTokenService);

        const provider = LLMFactory.create(
            { provider: 'github-copilot', model: 'claude-3.5-sonnet' },
            { workspaceId: 'ws-123' }
        );

        expect(provider).toBeInstanceOf(CopilotAdapter);
        expect(provider.providerName).toBe('github-copilot');
        expect(provider.modelName).toBe('claude-3.5-sonnet');
    });

    it('deve priorizar options.copilotTokenService e usar model padrão gpt-4o quando omitido', () => {
        const overrideTokenService: ICopilotTokenProvider = {
            getCopilotToken: vi.fn(),
            invalidateToken: vi.fn(),
        };

        const provider = LLMFactory.create(
            { provider: 'github-copilot' },
            { workspaceId: 'ws-override', copilotTokenService: overrideTokenService }
        );

        expect(provider).toBeInstanceOf(CopilotAdapter);
        expect(provider.modelName).toBe('gpt-4o');
    });

    it('deve lançar erro claro quando copilotTokenService não estiver configurado para github-copilot', () => {
        expect(() =>
            LLMFactory.create({ provider: 'github-copilot' }, { workspaceId: 'ws-1' })
        ).toThrow(/CopilotTokenService/i);
    });

    it('deve lançar erro claro quando workspaceId não for fornecido para github-copilot, mesmo com apiKey preenchido', () => {
        LLMFactory.configureCopilotTokenService(mockTokenService);

        expect(() => LLMFactory.create({ provider: 'github-copilot' })).toThrow(/workspaceId/i);
        expect(() =>
            LLMFactory.create({ provider: 'github-copilot', apiKey: 'ws-fallback' })
        ).toThrow(/workspaceId/i);
    });

    it('deve lançar erro para provedor não suportado', () => {
        expect(() => LLMFactory.create({ provider: 'unknown' as any })).toThrow(/não suportado/i);
    });
});
