import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';

vi.mock('../usecases/LoginUserUseCase.js', () => ({
    LoginUserUseCase: {
        verify: vi.fn(),
    },
}));

import { createLlmRouter } from './llmRouter.js';
import { LLMModelsController } from '../controllers/LLMModelsController.js';
import {
    CopilotModelCatalogService,
    CopilotUpstreamError,
} from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';
import { LoginUserUseCase } from '../usecases/LoginUserUseCase.js';
import { Role } from '../domain/Role.js';

describe('llmRouter (Integration with authMiddleware & tenantGuard)', () => {
    let app: express.Express;
    let server: Server;
    let baseUrl: string;
    let catalogServiceMock: {
        listModels: ReturnType<typeof vi.fn>;
    };

    beforeEach(async () => {
        vi.clearAllMocks();

        catalogServiceMock = {
            listModels: vi.fn(),
        };

        const controller = new LLMModelsController(
            catalogServiceMock as unknown as CopilotModelCatalogService
        );

        app = express();
        app.use(express.json());
        app.use('/api', createLlmRouter(controller));

        await new Promise<void>((resolve) => {
            server = app.listen(0, () => {
                const addr = server.address();
                if (addr && typeof addr === 'object') {
                    baseUrl = `http://127.0.0.1:${addr.port}/api`;
                }
                resolve();
            });
        });
    });

    afterEach(async () => {
        await new Promise<void>((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
        });
    });

    describe('Autenticação (401 Unauthorized)', () => {
        it('deve retornar 401 sem header Authorization Bearer', async () => {
            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`);

            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toContain('Unauthorized');
            expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
        });

        it('deve retornar 401 quando o JWT for inválido', async () => {
            vi.mocked(LoginUserUseCase.verify).mockRejectedValue(new Error('Invalid token'));

            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer bad-jwt' },
            });

            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe('Unauthorized: invalid or expired token.');
            expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
        });
    });

    describe('Isolamento Multi-tenant / tenantGuard (403 Forbidden)', () => {
        it('deve retornar 403 em acesso cross-tenant quando JWT não inclui o workspaceId', async () => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'dev@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-other'],
            });

            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(403);
            const body = await res.json();
            expect(body.error).toBe('Forbidden: access to this workspace is denied.');
            expect(catalogServiceMock.listModels).not.toHaveBeenCalled();
        });
    });

    describe('GET /llm/copilot/:workspaceId/models', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'dev@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-1'],
            });
        });

        it('deve retornar 200 OK com provider, workspaceId e lista de modelos', async () => {
            const models = [
                {
                    id: 'gpt-4o',
                    name: 'GPT-4o',
                    vendor: 'openai',
                    modelPickerEnabled: true,
                },
                {
                    id: 'claude-3.5-sonnet',
                    name: 'Claude 3.5 Sonnet',
                    vendor: 'anthropic',
                    modelPickerEnabled: true,
                },
            ];
            catalogServiceMock.listModels.mockResolvedValue(models);

            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(200);
            expect(catalogServiceMock.listModels).toHaveBeenCalledWith('ws-1');
            expect(await res.json()).toEqual({
                provider: 'github-copilot',
                workspaceId: 'ws-1',
                models,
            });
        });

        it('deve retornar 412 Precondition Failed quando CopilotNotConnectedError for lançada', async () => {
            catalogServiceMock.listModels.mockRejectedValue(
                new CopilotNotConnectedError('GitHub Copilot is not connected for workspace "ws-1".')
            );

            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(412);
            expect(await res.json()).toEqual({
                error: 'GitHub Copilot is not connected for workspace "ws-1".',
            });
        });

        it('deve retornar 502 Bad Gateway quando CopilotUpstreamError for lançada', async () => {
            catalogServiceMock.listModels.mockRejectedValue(
                new CopilotUpstreamError('GitHub Copilot models request failed with HTTP 503.', 503)
            );

            const res = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(502);
            expect(await res.json()).toEqual({
                error: 'Failed to retrieve GitHub Copilot models.',
            });
        });
    });
});
