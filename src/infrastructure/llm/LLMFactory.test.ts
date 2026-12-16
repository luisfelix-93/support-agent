import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LLMFactory } from './LLMFactory.js';
import { OpenAIAdapter } from './OpenAIAdapter.js';
import { AnthropicAdapter } from './AnthropicAdapter.js';
import { GeminiAdapter } from './GeminiAdapter.js';
import { CopilotAdapter } from './CopilotAdapter.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import type { ICopilotModelCatalog } from './CopilotModelCatalogService.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';

const { mockChatCreate, mockResponsesCreate } = vi.hoisted(() => ({
    mockChatCreate: vi.fn(),
    mockResponsesCreate: vi.fn(),
}));

vi.mock('openai', () => ({
    default: vi.fn().mockImplementation(function () {
        return {
            chat: {
                completions: {
                    create: mockChatCreate,
                },
            },
            responses: {
                create: mockResponsesCreate,
            },
        };
    }),
}));

describe('LLMFactory', () => {
    const mockTokenService: ICopilotTokenProvider = {
        getCopilotToken: vi.fn(),
        invalidateToken: vi.fn(),
    };

    beforeEach(() => {
        LLMFactory.resetCopilotTokenService();
        LLMFactory.resetCopilotModelCatalog();
        vi.clearAllMocks();
    });

    afterEach(() => {
        LLMFactory.resetCopilotTokenService();
        LLMFactory.resetCopilotModelCatalog();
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

    it('deve injetar copilotModelCatalog configurado globalmente no CopilotAdapter', async () => {
        vi.mocked(mockTokenService.getCopilotToken).mockResolvedValueOnce({
            token: 'copilot-token',
            apiEndpoint: 'https://api.githubcopilot.com',
            expiresAt: 9999999999,
        });
        const globalCatalog: ICopilotModelCatalog = {
            listModels: vi.fn(),
            getModelById: vi.fn().mockResolvedValueOnce({
                id: 'gpt-5-codex',
                name: 'GPT-5 Codex',
                supportedEndpoints: ['/responses'],
            }),
            invalidateCache: vi.fn(),
        };
        mockResponsesCreate.mockResolvedValueOnce({ output_text: 'Via catálogo global' });
        LLMFactory.configureCopilotTokenService(mockTokenService);
        LLMFactory.configureCopilotModelCatalog(globalCatalog);

        const provider = LLMFactory.create(
            { provider: 'github-copilot', model: 'gpt-5-codex' },
            { workspaceId: 'ws-123' }
        );
        const context = new ChatContext('thread-1', 'ws-123', [new Message('m-1', 'user', 'Olá')]);
        const result = await provider.generateResponse(context);

        expect(globalCatalog.getModelById).toHaveBeenCalledWith('ws-123', 'gpt-5-codex');
        expect(mockResponsesCreate).toHaveBeenCalledTimes(1);
        expect(mockChatCreate).not.toHaveBeenCalled();
        expect(result).toEqual({
            type: 'text',
            content: 'Via catálogo global',
        });
    });

    it('deve priorizar options.copilotModelCatalog sobre o catálogo configurado globalmente', async () => {
        vi.mocked(mockTokenService.getCopilotToken).mockResolvedValueOnce({
            token: 'copilot-token',
            apiEndpoint: 'https://api.githubcopilot.com',
            expiresAt: 9999999999,
        });
        const globalCatalog: ICopilotModelCatalog = {
            listModels: vi.fn(),
            getModelById: vi.fn(),
            invalidateCache: vi.fn(),
        };
        const overrideCatalog: ICopilotModelCatalog = {
            listModels: vi.fn(),
            getModelById: vi.fn().mockResolvedValueOnce({
                id: 'gpt-5-codex',
                name: 'GPT-5 Codex',
                supportedEndpoints: ['/responses'],
            }),
            invalidateCache: vi.fn(),
        };
        mockResponsesCreate.mockResolvedValueOnce({ output_text: 'Via catálogo override' });
        LLMFactory.configureCopilotTokenService(mockTokenService);
        LLMFactory.configureCopilotModelCatalog(globalCatalog);

        const provider = LLMFactory.create(
            { provider: 'github-copilot', model: 'gpt-5-codex' },
            { workspaceId: 'ws-override', copilotModelCatalog: overrideCatalog }
        );
        const context = new ChatContext('thread-1', 'ws-override', [new Message('m-1', 'user', 'Olá')]);
        const result = await provider.generateResponse(context);

        expect(overrideCatalog.getModelById).toHaveBeenCalledWith('ws-override', 'gpt-5-codex');
        expect(globalCatalog.getModelById).not.toHaveBeenCalled();
        expect(mockResponsesCreate).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
            type: 'text',
            content: 'Via catálogo override',
        });
    });
});
