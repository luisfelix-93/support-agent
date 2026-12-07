import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LLMModelsController } from './LLMModelsController.js';
import {
    CopilotModelCatalogService,
    CopilotUpstreamError,
} from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';

describe('LLMModelsController', () => {
    let catalogServiceMock: {
        listModels: ReturnType<typeof vi.fn>;
    };
    let controller: LLMModelsController;

    const authedUser = {
        sub: 'user-1',
        email: 'dev@acme.com',
        role: 'USER' as any,
        workspaceIds: ['ws-1', 'ws-2'],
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
            ...overrides,
        }) as any;

    beforeEach(() => {
        catalogServiceMock = {
            listModels: vi.fn(),
        };
        controller = new LLMModelsController(
            catalogServiceMock as unknown as CopilotModelCatalogService
        );
    });

    it('deve retornar 401 quando req.user estiver ausente', async () => {
        const req = createMockReq({ user: undefined });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(res.status).toHaveBeenCalledWith(401);
        expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
    });

    it('deve retornar 400 quando workspaceId estiver ausente ou vazio', async () => {
        const req = createMockReq({ params: { workspaceId: '   ' } });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(res.status).toHaveBeenCalledWith(400);
        expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
    });

    it('deve retornar 403 quando usuário não tiver acesso ao workspaceId', async () => {
        const req = createMockReq({ params: { workspaceId: 'ws-forbidden' } });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(res.status).toHaveBeenCalledWith(403);
        expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
    });

    it('deve retornar 200 com lista de modelos do Copilot', async () => {
        const models = [
            { id: 'gpt-4o', name: 'GPT-4o', vendor: 'openai', modelPickerEnabled: true },
            { id: 'claude-3.5-sonnet', name: 'Claude 3.5 Sonnet', vendor: 'anthropic' },
        ];
        catalogServiceMock.listModels.mockResolvedValueOnce(models);

        const req = createMockReq({ params: { workspaceId: 'ws-1' } });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(catalogServiceMock.listModels).toHaveBeenCalledWith('ws-1');
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({
            provider: 'github-copilot',
            workspaceId: 'ws-1',
            models,
        });
    });

    it('deve retornar 412 quando GitHub Copilot não estiver conectado para o workspace', async () => {
        catalogServiceMock.listModels.mockRejectedValueOnce(
            new CopilotNotConnectedError('GitHub Copilot is not connected for workspace "ws-1".')
        );

        const req = createMockReq({ params: { workspaceId: 'ws-1' } });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(res.status).toHaveBeenCalledWith(412);
        expect(res.json).toHaveBeenCalledWith({
            error: 'GitHub Copilot is not connected for workspace "ws-1".',
        });
    });

    it('deve retornar 502 quando ocorrer erro upstream ao buscar modelos', async () => {
        catalogServiceMock.listModels.mockRejectedValueOnce(
            new CopilotUpstreamError('GitHub Copilot models request failed with HTTP 503.', 503)
        );

        const req = createMockReq({ params: { workspaceId: 'ws-1' } });
        const res = createMockRes();

        await controller.listCopilotModels(req, res);

        expect(res.status).toHaveBeenCalledWith(502);
        expect(res.json).toHaveBeenCalledWith({
            error: 'GitHub Copilot models request failed with HTTP 503.',
        });
    });
});
