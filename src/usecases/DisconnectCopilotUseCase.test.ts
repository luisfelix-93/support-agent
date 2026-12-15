import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    DisconnectCopilotUseCase,
    CopilotDisconnectConflictError,
} from './DisconnectCopilotUseCase.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from './GetWorkspaceLlmConfigUseCase.js';
import { Tenant } from '../domain/Tenant.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import type { GitHubDeviceAuthService } from '../infrastructure/llm/GitHubDeviceAuthService.js';
import type { CopilotModelCatalogService } from '../infrastructure/llm/CopilotModelCatalogService.js';

describe('DisconnectCopilotUseCase', () => {
    let mockTenantRepository: ITenantRepository;
    let mockDeviceAuthService: Pick<GitHubDeviceAuthService, 'disconnect'>;
    let mockCatalogService: Pick<CopilotModelCatalogService, 'invalidateCache'>;
    let useCase: DisconnectCopilotUseCase;

    beforeEach(() => {
        mockTenantRepository = {
            findByWorkspaceId: vi.fn(),
            save: vi.fn(),
            updateLlmConfig: vi.fn().mockResolvedValue(true),
        };
        mockDeviceAuthService = {
            disconnect: vi.fn().mockResolvedValue(undefined),
        };
        mockCatalogService = {
            invalidateCache: vi.fn().mockResolvedValue(undefined),
        };

        useCase = new DisconnectCopilotUseCase(
            mockTenantRepository,
            mockDeviceAuthService,
            mockCatalogService
        );
    });

    it('deve lançar InvalidWorkspaceLlmConfigError quando workspaceId for vazio ou apenas espaços', async () => {
        await expect(useCase.execute('')).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        await expect(useCase.execute('   ')).rejects.toThrow(InvalidWorkspaceLlmConfigError);
        expect(mockTenantRepository.findByWorkspaceId).not.toHaveBeenCalled();
        expect(mockDeviceAuthService.disconnect).not.toHaveBeenCalled();
        expect(mockCatalogService.invalidateCache).not.toHaveBeenCalled();
    });

    it('deve lançar CopilotDisconnectConflictError antes de desconectar quando ativo for Copilot sem fallback', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        await expect(useCase.execute('ws-1')).rejects.toThrow(CopilotDisconnectConflictError);
        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
        expect(mockDeviceAuthService.disconnect).not.toHaveBeenCalled();
        expect(mockCatalogService.invalidateCache).not.toHaveBeenCalled();
    });

    it('deve lançar CopilotDisconnectConflictError quando fallback também for github-copilot', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                { provider: 'github-copilot', model: 'claude-3.5-sonnet' }
            )
        );

        await expect(useCase.execute('ws-1')).rejects.toThrow(CopilotDisconnectConflictError);
        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
        expect(mockDeviceAuthService.disconnect).not.toHaveBeenCalled();
        expect(mockCatalogService.invalidateCache).not.toHaveBeenCalled();
    });

    it('deve aplicar fallback automático em ordem fail-safe (updateLlmConfig -> disconnect -> invalidateCache)', async () => {
        const callOrder: string[] = [];
        const fallback = { provider: 'openai' as const, model: 'gpt-4o-mini', apiKey: 'sk-fallback' };

        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                fallback
            )
        );
        vi.mocked(mockTenantRepository.updateLlmConfig).mockImplementation(async () => {
            callOrder.push('updateLlmConfig');
            return true;
        });
        vi.mocked(mockDeviceAuthService.disconnect).mockImplementation(async () => {
            callOrder.push('disconnect');
        });
        vi.mocked(mockCatalogService.invalidateCache).mockImplementation(async () => {
            callOrder.push('invalidateCache');
        });

        const result = await useCase.execute(' ws-1 ');

        expect(callOrder).toEqual(['updateLlmConfig', 'disconnect', 'invalidateCache']);
        expect(mockTenantRepository.updateLlmConfig).toHaveBeenCalledWith('ws-1', fallback, null);
        expect(result).toEqual({
            status: 'disconnected',
            workspaceId: 'ws-1',
            fallbackApplied: true,
            activeLlm: {
                provider: 'openai',
                model: 'gpt-4o-mini',
            },
        });
        expect('apiKey' in result.activeLlm!).toBe(false);
        expect(JSON.stringify(result)).not.toContain('sk-fallback');
    });

    it('não deve desconectar nem invalidar cache se updateLlmConfig retornar false ou falhar', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.example.com', apiKey: '' },
                true,
                undefined,
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-fallback' }
            )
        );
        vi.mocked(mockTenantRepository.updateLlmConfig).mockResolvedValue(false);

        await expect(useCase.execute('ws-1')).rejects.toThrow(WorkspaceNotFoundError);
        expect(mockDeviceAuthService.disconnect).not.toHaveBeenCalled();
        expect(mockCatalogService.invalidateCache).not.toHaveBeenCalled();
    });

    it('deve desconectar normalmente com fallbackApplied=false quando provedor ativo não for Copilot', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(
            new Tenant(
                'ws-1',
                { provider: 'anthropic', model: 'claude-3-7-sonnet', apiKey: 'sk-ant-123' },
                { url: 'https://mcp.example.com', apiKey: '' }
            )
        );

        const result = await useCase.execute('ws-1');

        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
        expect(mockDeviceAuthService.disconnect).toHaveBeenCalledWith('ws-1');
        expect(mockCatalogService.invalidateCache).toHaveBeenCalledWith('ws-1');
        expect(result).toEqual({
            status: 'disconnected',
            workspaceId: 'ws-1',
            fallbackApplied: false,
            activeLlm: {
                provider: 'anthropic',
                model: 'claude-3-7-sonnet',
            },
        });
    });

    it('deve desconectar e invalidar cache mesmo quando tenant não existir', async () => {
        vi.mocked(mockTenantRepository.findByWorkspaceId).mockResolvedValue(null);

        const result = await useCase.execute('ws-orphan');

        expect(mockTenantRepository.updateLlmConfig).not.toHaveBeenCalled();
        expect(mockDeviceAuthService.disconnect).toHaveBeenCalledWith('ws-orphan');
        expect(mockCatalogService.invalidateCache).toHaveBeenCalledWith('ws-orphan');
        expect(result).toEqual({
            status: 'disconnected',
            workspaceId: 'ws-orphan',
            fallbackApplied: false,
        });
    });
});
