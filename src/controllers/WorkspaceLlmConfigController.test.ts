import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WorkspaceLlmConfigController } from './WorkspaceLlmConfigController.js';
import { CopilotUpstreamError } from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
    type WorkspaceLlmConfigView,
} from '../usecases/GetWorkspaceLlmConfigUseCase.js';

describe('WorkspaceLlmConfigController', () => {
    let getWorkspaceLlmConfigUseCaseMock: {
        execute: ReturnType<typeof vi.fn>;
    };
    let updateWorkspaceLlmConfigUseCaseMock: {
        execute: ReturnType<typeof vi.fn>;
    };
    let controller: WorkspaceLlmConfigController;

    const authedUser = {
        sub: 'user-1',
        email: 'admin@acme.com',
        role: 'ADMIN' as any,
        workspaceIds: ['ws-1', 'ws-2'],
    };

    const safeConfigDto: WorkspaceLlmConfigView = {
        workspaceId: 'ws-1',
        llmConfig: {
            provider: 'openai',
            model: 'gpt-4o-mini',
            hasApiKey: true,
            maskedApiKey: '***...1234',
        },
        fallbackLlmConfig: null,
        copilotConnected: false,
    };

    const createMockRes = () => {
        const res = {} as any;
        res.status = vi.fn().mockReturnValue(res);
        res.json = vi.fn().mockImplementation((payload: unknown) => payload);
        return res;
    };

    const createMockReq = (overrides: Record<string, unknown> = {}) =>
        ({
            user: authedUser,
            params: { workspaceId: 'ws-1' },
            body: {},
            ...overrides,
        }) as any;

    beforeEach(() => {
        getWorkspaceLlmConfigUseCaseMock = {
            execute: vi.fn(),
        };
        updateWorkspaceLlmConfigUseCaseMock = {
            execute: vi.fn(),
        };

        controller = new WorkspaceLlmConfigController(
            getWorkspaceLlmConfigUseCaseMock,
            updateWorkspaceLlmConfigUseCaseMock
        );
    });

    describe('getConfig', () => {
        it('deve retornar 401 quando req.user estiver ausente', async () => {
            const req = createMockReq({ user: undefined });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Unauthorized: authentication required.',
            });
            expect(getWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 400 quando workspaceId estiver vazio ou ausente', async () => {
            const req = createMockReq({ params: { workspaceId: '   ' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'workspaceId is required.',
            });
            expect(getWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 403 em acesso cross-tenant quando usuário não pertencer ao workspace', async () => {
            const req = createMockReq({ params: { workspaceId: 'ws-forbidden' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Forbidden: access to this workspace is denied.',
            });
            expect(getWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 200 com DTO seguro ao consultar configuração do workspace', async () => {
            getWorkspaceLlmConfigUseCaseMock.execute.mockResolvedValueOnce(safeConfigDto);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(getWorkspaceLlmConfigUseCaseMock.execute).toHaveBeenCalledWith('ws-1');
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(safeConfigDto);
        });

        it('deve retornar 400 quando use case lançar InvalidWorkspaceLlmConfigError', async () => {
            getWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new InvalidWorkspaceLlmConfigError('workspaceId is required.')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'workspaceId is required.',
            });
        });

        it('deve retornar 404 quando WorkspaceNotFoundError for lançada', async () => {
            getWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new WorkspaceNotFoundError('Workspace "ws-1" not found.')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Workspace "ws-1" not found.',
            });
        });

        it('deve retornar 500 quando ocorrer erro inesperado', async () => {
            getWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new Error('Database timeout')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.getConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to retrieve workspace LLM configuration.',
            });
        });
    });

    describe('updateConfig', () => {
        it('deve retornar 401 quando req.user estiver ausente', async () => {
            const req = createMockReq({
                user: undefined,
                body: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-1234' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(updateWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 400 quando workspaceId estiver vazio', async () => {
            const req = createMockReq({
                params: { workspaceId: '' },
                body: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-1234' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'workspaceId is required.',
            });
            expect(updateWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 403 em acesso cross-tenant quando usuário não pertencer ao workspace', async () => {
            const req = createMockReq({
                params: { workspaceId: 'ws-forbidden' },
                body: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-1234' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Forbidden: access to this workspace is denied.',
            });
            expect(updateWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it.each([
            ['ausente (undefined)', undefined],
            ['nulo (null)', null],
            ['string não-objeto', 'invalid-body'],
            ['array JSON', ['openai']],
        ])('deve retornar 400 quando req.body for inválido (%s)', async (_label, invalidBody) => {
            const req = createMockReq({ body: invalidBody });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Request body must be a JSON object.',
            });
            expect(updateWorkspaceLlmConfigUseCaseMock.execute).not.toHaveBeenCalled();
        });

        it('deve retornar 200 com DTO seguro ao atualizar configuração LLM', async () => {
            const updatedView: WorkspaceLlmConfigView = {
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
            };
            updateWorkspaceLlmConfigUseCaseMock.execute.mockResolvedValueOnce(updatedView);

            const req = createMockReq({
                params: { workspaceId: 'ws-1' },
                body: { provider: 'github-copilot', model: 'gpt-4o' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(updateWorkspaceLlmConfigUseCaseMock.execute).toHaveBeenCalledWith({
                workspaceId: 'ws-1',
                provider: 'github-copilot',
                model: 'gpt-4o',
                apiKey: undefined,
            });
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(updatedView);
        });

        it('deve retornar 400 quando use case lançar InvalidWorkspaceLlmConfigError', async () => {
            updateWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new InvalidWorkspaceLlmConfigError('Invalid LLM provider.')
            );

            const req = createMockReq({
                body: { provider: 'invalid-provider', model: 'gpt-4o' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Invalid LLM provider.',
            });
        });

        it('deve retornar 404 quando WorkspaceNotFoundError for lançada', async () => {
            updateWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new WorkspaceNotFoundError('Workspace "ws-1" not found.')
            );

            const req = createMockReq({
                body: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-1234' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Workspace "ws-1" not found.',
            });
        });

        it('deve retornar 412 quando CopilotNotConnectedError for lançada', async () => {
            updateWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new CopilotNotConnectedError('GitHub Copilot is not connected for workspace "ws-1".')
            );

            const req = createMockReq({
                body: { provider: 'github-copilot', model: 'gpt-4o' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(412);
            expect(res.json).toHaveBeenCalledWith({
                error: 'GitHub Copilot is not connected for workspace "ws-1".',
            });
        });

        it('deve retornar 502 quando CopilotUpstreamError for lançada', async () => {
            updateWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new CopilotUpstreamError('GitHub Copilot models request failed with HTTP 503.', 503)
            );

            const req = createMockReq({
                body: { provider: 'github-copilot', model: 'gpt-4o' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(502);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to retrieve GitHub Copilot models.',
            });
        });

        it('deve retornar 500 quando ocorrer erro inesperado', async () => {
            updateWorkspaceLlmConfigUseCaseMock.execute.mockRejectedValueOnce(
                new Error('Unexpected Mongo failure')
            );

            const req = createMockReq({
                body: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-1234' },
            });
            const res = createMockRes();

            await controller.updateConfig(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to update workspace LLM configuration.',
            });
        });
    });
});
