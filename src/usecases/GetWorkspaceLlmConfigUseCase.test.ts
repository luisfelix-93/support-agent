import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    GetWorkspaceLlmConfigUseCase,
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
    toSafeWorkspaceLlmConfigView,
} from './GetWorkspaceLlmConfigUseCase.js';
import { Tenant } from '../domain/Tenant.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';

describe('GetWorkspaceLlmConfigUseCase', () => {
    let mockTenantRepository: ITenantRepository;
    let mockCopilotAuthRepository: ICopilotAuthRepository;

    beforeEach(() => {
        mockTenantRepository = {
            findByWorkspaceId: vi.fn(),
            findByWorkspaceIdSafe: vi.fn(),
            save: vi.fn(),
            updateLlmConfig: vi.fn(),
        };
        mockCopilotAuthRepository = {
            save: vi.fn(),
            findByWorkspaceId: vi.fn().mockResolvedValue(null),
            deleteByWorkspaceId: vi.fn(),
            ensureIndexes: vi.fn(),
        };
    });

    describe('toSafeWorkspaceLlmConfigView', () => {
        it('deve mascarar apiKey longa, preservar chaves já mascaradas e ocultar segredos do fallback', () => {
            const viewLong = toSafeWorkspaceLlmConfigView(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o', apiKey: '  sk-test-12345678  ' },
                { provider: 'anthropic', model: 'claude-3-5-sonnet', apiKey: 'sk-ant-secret-9999' },
                true
            );

            expect(viewLong).toEqual({
                workspaceId: 'ws-1',
                llmConfig: {
                    provider: 'openai',
                    model: 'gpt-4o',
                    hasApiKey: true,
                    maskedApiKey: '***...5678',
                },
                fallbackLlmConfig: {
                    provider: 'anthropic',
                    model: 'claude-3-5-sonnet',
                    hasApiKey: true,
                },
                copilotConnected: true,
            });
            expect('apiKey' in viewLong.llmConfig).toBe(false);
            expect('apiKey' in viewLong.fallbackLlmConfig!).toBe(false);
            expect('maskedApiKey' in viewLong.fallbackLlmConfig!).toBe(false);

            const viewAlreadyMasked = toSafeWorkspaceLlmConfigView(
                'ws-2',
                { provider: 'openai', apiKey: '***...abcd' },
                undefined,
                false
            );
            expect(viewAlreadyMasked.llmConfig.maskedApiKey).toBe('***...abcd');

            const viewShort = toSafeWorkspaceLlmConfigView(
                'ws-3',
                { provider: 'openai', apiKey: '1234' },
                undefined,
                false
            );
            expect(viewShort.llmConfig.maskedApiKey).toBe('****');

            const viewShortAlreadyMasked = toSafeWorkspaceLlmConfigView(
                'ws-4',
                { provider: 'openai', apiKey: '****' },
                undefined,
                false
            );
            expect(viewShortAlreadyMasked.llmConfig.maskedApiKey).toBe('****');
        });
    });

    it('deve lançar InvalidWorkspaceLlmConfigError quando workspaceId for vazio ou apenas espaços', async () => {
        const useCase = new GetWorkspaceLlmConfigUseCase(
            mockTenantRepository,
            mockCopilotAuthRepository
        );

        await expect(useCase.execute('')).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        await expect(useCase.execute('   ')).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        expect(mockTenantRepository.findByWorkspaceIdSafe).not.toHaveBeenCalled();
        expect(mockTenantRepository.findByWorkspaceId).not.toHaveBeenCalled();
    });

    it('deve lançar WorkspaceNotFoundError quando tenant não existir', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceIdSafe!).mockResolvedValue(null);
        const useCase = new GetWorkspaceLlmConfigUseCase(
            mockTenantRepository,
            mockCopilotAuthRepository
        );

        await expect(useCase.execute('ws-missing')).rejects.toThrow(WorkspaceNotFoundError);
    });

    it('deve retornar visão segura para tenant BYOK usando findByWorkspaceIdSafe', async () => {
        const safeTenant = new Tenant(
            'ws-byok',
            { provider: 'openai', model: 'gpt-4o', apiKey: '***...4321' },
            { url: 'https://mcp.example.com', apiKey: '***...mcp1' },
            true
        );
        vi.mocked(mockTenantRepository.findByWorkspaceIdSafe!).mockResolvedValue(safeTenant);

        const useCase = new GetWorkspaceLlmConfigUseCase(
            mockTenantRepository,
            mockCopilotAuthRepository
        );
        const result = await useCase.execute('  ws-byok  ');

        expect(mockTenantRepository.findByWorkspaceIdSafe).toHaveBeenCalledWith('ws-byok');
        expect(mockTenantRepository.findByWorkspaceId).not.toHaveBeenCalled();
        expect(mockCopilotAuthRepository.findByWorkspaceId).toHaveBeenCalledWith('ws-byok');
        expect(result).toEqual({
            workspaceId: 'ws-byok',
            llmConfig: {
                provider: 'openai',
                model: 'gpt-4o',
                hasApiKey: true,
                maskedApiKey: '***...4321',
            },
            fallbackLlmConfig: null,
            copilotConnected: false,
        });
    });

    it('deve mascarar apiKey em texto plano para tenant BYOK via fallback findByWorkspaceId', async () => {
        const repoWithoutSafe: ITenantRepository = {
            findByWorkspaceId: vi.fn().mockResolvedValue(
                new Tenant(
                    'ws-byok-raw',
                    { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-plain-secret-9876' },
                    { url: 'https://mcp.example.com', apiKey: 'mcp-secret' },
                    true
                )
            ),
            save: vi.fn(),
            updateLlmConfig: vi.fn(),
        };

        const useCase = new GetWorkspaceLlmConfigUseCase(repoWithoutSafe, mockCopilotAuthRepository);
        const result = await useCase.execute('ws-byok-raw');

        expect(repoWithoutSafe.findByWorkspaceId).toHaveBeenCalledWith('ws-byok-raw');
        expect(result).toEqual({
            workspaceId: 'ws-byok-raw',
            llmConfig: {
                provider: 'openai',
                model: 'gpt-4o',
                hasApiKey: true,
                maskedApiKey: '***...9876',
            },
            fallbackLlmConfig: null,
            copilotConnected: false,
        });
        expect('apiKey' in result.llmConfig).toBe(false);
        expect(JSON.stringify(result)).not.toContain('sk-plain-secret-9876');
    });

    it('deve usar findByWorkspaceId quando findByWorkspaceIdSafe não estiver implementado e retornar Copilot + fallback', async () => {
        const repoWithoutSafe: ITenantRepository = {
            findByWorkspaceId: vi.fn().mockResolvedValue(
                new Tenant(
                    'ws-copilot',
                    { provider: 'github-copilot', model: 'gpt-4o' },
                    { url: 'https://mcp.example.com', apiKey: '' },
                    true,
                    undefined,
                    { provider: 'anthropic', model: 'claude-3-7-sonnet', apiKey: 'sk-ant-raw-secret' }
                )
            ),
            save: vi.fn(),
            updateLlmConfig: vi.fn(),
        };
        vi.mocked(mockCopilotAuthRepository.findByWorkspaceId).mockResolvedValue(
            new CopilotAuth({
                workspaceId: 'ws-copilot',
                githubAccessToken: 'ghu_secret',
                githubLogin: 'octocat',
            })
        );

        const useCase = new GetWorkspaceLlmConfigUseCase(repoWithoutSafe, mockCopilotAuthRepository);
        const result = await useCase.execute('ws-copilot');

        expect(result).toEqual({
            workspaceId: 'ws-copilot',
            llmConfig: {
                provider: 'github-copilot',
                model: 'gpt-4o',
                hasApiKey: false,
            },
            fallbackLlmConfig: {
                provider: 'anthropic',
                model: 'claude-3-7-sonnet',
                hasApiKey: true,
            },
            copilotConnected: true,
        });
        expect('maskedApiKey' in result.llmConfig).toBe(false);
        expect('apiKey' in result.fallbackLlmConfig!).toBe(false);
        expect('maskedApiKey' in result.fallbackLlmConfig!).toBe(false);
        expect(JSON.stringify(result)).not.toContain('sk-ant-raw-secret');
    });
});
