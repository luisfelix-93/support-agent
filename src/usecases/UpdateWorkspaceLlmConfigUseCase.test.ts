import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    UpdateWorkspaceLlmConfigUseCase,
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from './UpdateWorkspaceLlmConfigUseCase.js';
import { Tenant } from '../domain/Tenant.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import type {
    CopilotModelCatalogService,
    CopilotModelSummary,
} from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotUpstreamError } from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';

describe('UpdateWorkspaceLlmConfigUseCase', () => {
    let mockTenantRepository: ITenantRepository;
    let mockCatalogService: Pick<CopilotModelCatalogService, 'listModels'>;
    let mockCopilotAuthRepository: ICopilotAuthRepository;
    let useCase: UpdateWorkspaceLlmConfigUseCase;

    const eligibleGpt4o: CopilotModelSummary = {
        id: 'gpt-4o',
        name: 'GPT-4o',
        modelPickerEnabled: true,
        capabilities: { type: 'chat', supports: { tool_calls: true } },
    };
    const eligibleClaude: CopilotModelSummary = {
        id: 'claude-3.5-sonnet',
        name: 'Claude 3.5 Sonnet',
        modelPickerEnabled: true,
        capabilities: { type: 'chat', supports: { tool_calls: true } },
    };
    const ineligibleNoToolCalls: CopilotModelSummary = {
        id: 'o1-mini',
        name: 'o1-mini',
        modelPickerEnabled: true,
        capabilities: { type: 'chat', supports: { tool_calls: false } },
    };
    const ineligibleEmbeddings: CopilotModelSummary = {
        id: 'text-embedding-3-small',
        name: 'Text Embedding 3 Small',
        modelPickerEnabled: true,
        capabilities: { type: 'embeddings', supports: { tool_calls: true } },
    };
    const ineligiblePickerDisabled: CopilotModelSummary = {
        id: 'kimi-k3-base',
        name: 'Experimental',
        modelPickerEnabled: false,
        capabilities: { type: 'chat', supports: { tool_calls: true } },
    };
    const ineligiblePolicyDisabled: CopilotModelSummary = {
        id: 'gpt-5-preview',
        name: 'GPT-5 Preview',
        modelPickerEnabled: true,
        policyState: 'disabled',
        capabilities: { type: 'chat', supports: { tool_calls: true } },
    };

    beforeEach(() => {
        mockTenantRepository = {
            findByWorkspaceId: vi.fn(),
            save: vi.fn(),
            updateLlmConfig: vi.fn().mockResolvedValue(true),
        };
        mockCatalogService = {
            listModels: vi
                .fn()
                .mockResolvedValue([
                    eligibleGpt4o,
                    eligibleClaude,
                    ineligibleNoToolCalls,
                    ineligibleEmbeddings,
                    ineligiblePickerDisabled,
                    ineligiblePolicyDisabled,
                ]),
        };
        mockCopilotAuthRepository = {
            save: vi.fn(),
            findByWorkspaceId: vi.fn().mockResolvedValue(null),
            deleteByWorkspaceId: vi.fn(),
            ensureIndexes: vi.fn(),
        };

        useCase = new UpdateWorkspaceLlmConfigUseCase(
            mockTenantRepository,
            mockCatalogService,
            mockCopilotAuthRepository
        );
    });

    it('deve validar workspaceId, provider, model e tipo de apiKey', async () => {
        await expect(
            useCase.execute({ workspaceId: '', provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: '   ', provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'invalid-provider', model: 'gpt-4o' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'openai', model: '   ' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'openai', model: 'gpt-4o', apiKey: 123 })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);
    });

    it('deve lançar WorkspaceNotFoundError quando tenant não existir ou updateLlmConfig retornar false', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(null);

        await expect(
            useCase.execute({
                workspaceId: 'ws-missing',
                provider: 'openai',
                model: 'gpt-4o',
                apiKey: 'sk-123456',
            })
        ).rejects.toThrow(WorkspaceNotFoundError);

        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-race',
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-existing-1' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );
        vi.mocked(mockTenantRepository.updateLlmConfig).mockResolvedValue(false);

        await expect(
            useCase.execute({
                workspaceId: 'ws-race',
                provider: 'openai',
                model: 'gpt-4o',
                apiKey: 'sk-new-2',
            })
        ).rejects.toThrow(WorkspaceNotFoundError);

        await expect(
            useCase.execute({
                workspaceId: 'ws-race',
                provider: 'github-copilot',
                model: 'gpt-4o',
            })
        ).rejects.toThrow(WorkspaceNotFoundError);
    });

    it('deve preservar provedor BYOK anterior em fallbackLlmConfig ao migrar para github-copilot', async () => {
        const currentByok = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'sk-openai-1234' };
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant('ws-1', currentByok, { url: 'https://mcp.example.com', apiKey: 'mcp-1' })
        );

        const result = await useCase.execute({
            workspaceId: ' ws-1 ',
            provider: 'github-copilot',
            model: 'gpt-4o',
        });

        expect(mockCatalogService.listModels).toHaveBeenCalledWith('ws-1');
        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'github-copilot', model: 'gpt-4o' },
            currentByok
        );
        expect(result).toEqual({
            workspaceId: 'ws-1',
            llmConfig: {
                provider: 'github-copilot',
                model: 'gpt-4o',
                hasApiKey: false,
            },
            fallbackLlmConfig: {
                provider: 'openai',
                model: 'gpt-4o-mini',
                hasApiKey: true,
            },
            copilotConnected: true,
        });
    });

    it('não deve sobrescrever fallbackLlmConfig ao trocar de modelo dentro de github-copilot', async () => {
        const originalFallback = {
            provider: 'anthropic' as const,
            model: 'claude-3-5-sonnet',
            apiKey: 'sk-ant-9999',
        };
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                originalFallback
            )
        );

        const result = await useCase.execute({
            workspaceId: 'ws-1',
            provider: 'github-copilot',
            model: 'claude-3.5-sonnet',
        });

        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'github-copilot', model: 'claude-3.5-sonnet' },
            undefined
        );
        expect(result.fallbackLlmConfig).toEqual({
            provider: 'anthropic',
            model: 'claude-3-5-sonnet',
            hasApiKey: true,
        });
    });

    it('deve rejeitar modelo Copilot sem tool_calls, sem type=chat ou ausente do catálogo', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'o1-mini' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({
                workspaceId: 'ws-1',
                provider: 'github-copilot',
                model: 'text-embedding-3-small',
            })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'unknown-model' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'kimi-k3-base' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'gpt-5-preview' })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);

        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
    });

    it('deve propagar CopilotNotConnectedError e CopilotUpstreamError do catálogo', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        vi.mocked(mockCatalogService.listModels).mockRejectedValueOnce(new CopilotNotConnectedError());
        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'gpt-4o' })
        ).rejects.toThrow(CopilotNotConnectedError);

        vi.mocked(mockCatalogService.listModels).mockRejectedValueOnce(
            new CopilotUpstreamError('Upstream failed', 502)
        );
        await expect(
            useCase.execute({ workspaceId: 'ws-1', provider: 'github-copilot', model: 'gpt-4o' })
        ).rejects.toThrow(CopilotUpstreamError);
    });

    it('deve atualizar para BYOK com nova apiKey e limpar fallbackLlmConfig', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-old' }
            )
        );
        vi.mocked(mockCopilotAuthRepository.findByWorkspaceId).mockResolvedValue(
            new CopilotAuth({ workspaceId: 'ws-1', githubAccessToken: 'ghu_abc' })
        );

        const result = await useCase.execute({
            workspaceId: 'ws-1',
            provider: 'google',
            model: 'gemini-2.5-pro',
            apiKey: '  AIza-new-key-9876  ',
        });

        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'google', model: 'gemini-2.5-pro', apiKey: 'AIza-new-key-9876' },
            null
        );
        expect(result).toEqual({
            workspaceId: 'ws-1',
            llmConfig: {
                provider: 'google',
                model: 'gemini-2.5-pro',
                hasApiKey: true,
                maskedApiKey: '***...9876',
            },
            fallbackLlmConfig: null,
            copilotConnected: true,
        });
        expect('apiKey' in result.llmConfig).toBe(false);
        expect(JSON.stringify(result)).not.toContain('AIza-new-key-9876');
    });

    it('deve sobrescrever apiKey quando trocar BYOK informando nova apiKey sem expor texto plano', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-old-1111' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        const result = await useCase.execute({
            workspaceId: 'ws-1',
            provider: 'openai',
            model: 'gpt-4o',
            apiKey: 'sk-brand-new-2222',
        });

        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-brand-new-2222' },
            null
        );
        expect(result.llmConfig).toEqual({
            provider: 'openai',
            model: 'gpt-4o',
            hasApiKey: true,
            maskedApiKey: '***...2222',
        });
        expect('apiKey' in result.llmConfig).toBe(false);
        expect(JSON.stringify(result)).not.toContain('sk-brand-new-2222');
    });

    it('deve reaproveitar apiKey atual quando permanecer no mesmo provedor BYOK', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-existing-4455' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        const result = await useCase.execute({
            workspaceId: 'ws-1',
            provider: 'openai',
            model: 'gpt-4o',
        });

        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-existing-4455' },
            null
        );
        expect(result.llmConfig.maskedApiKey).toBe('***...4455');
    });

    it('deve reaproveitar apiKey de fallbackLlmConfig ao voltar do Copilot para o provedor de fallback', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-ds-7788' }
            )
        );

        const result = await useCase.execute({
            workspaceId: 'ws-1',
            provider: 'deepseek',
            model: 'deepseek-reasoner',
        });

        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith(
            'ws-1',
            { provider: 'deepseek', model: 'deepseek-reasoner', apiKey: 'sk-ds-7788' },
            null
        );
        expect(result.llmConfig.maskedApiKey).toBe('***...7788');
        expect(result.fallbackLlmConfig).toBeNull();
    });

    it('deve exigir apiKey para BYOK quando não informada nem reaproveitável', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-openai' }
            )
        );

        await expect(
            useCase.execute({
                workspaceId: 'ws-1',
                provider: 'anthropic',
                model: 'claude-3-7-sonnet',
            })
        ).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
    });

    it('deve rejeitar apiKey mascarada (placeholder) para evitar sobrescrever a chave real', async () => {
        for (const masked of ['****', '***...1234']) {
            await expect(
                useCase.execute({
                    workspaceId: 'ws-1',
                    provider: 'openai',
                    model: 'gpt-4o',
                    apiKey: masked,
                })
            ).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        }
        expect(mockTenantRepository.findByWorkspaceId).not.toHaveBeenCalled();
        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
    });
});
