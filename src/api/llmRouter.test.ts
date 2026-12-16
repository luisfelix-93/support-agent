import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type { Redis } from 'ioredis';

vi.mock('../usecases/LoginUserUseCase.js', () => ({
    LoginUserUseCase: {
        verify: vi.fn(),
    },
}));

vi.mock('../infrastructure/database/MongoConnection.js', () => ({
    MongoConnection: {
        getDb: vi.fn(),
    },
}));

import { createLlmRouter } from './llmRouter.js';
import { createCopilotAuthRouter } from './copilotAuthRouter.js';
import { LLMModelsController } from '../controllers/LLMModelsController.js';
import { WorkspaceLlmConfigController } from '../controllers/WorkspaceLlmConfigController.js';
import { CopilotAuthController } from '../controllers/CopilotAuthController.js';
import {
    CopilotModelCatalogService,
    CopilotUpstreamError,
} from '../infrastructure/llm/CopilotModelCatalogService.js';
import {
    CopilotNotConnectedError,
    CopilotTokenService,
} from '../infrastructure/llm/CopilotTokenService.js';
import { GitHubDeviceAuthService } from '../infrastructure/llm/GitHubDeviceAuthService.js';
import { AESEncryptionService } from '../infrastructure/security/AESEncryptionService.js';
import { MongoConnection } from '../infrastructure/database/MongoConnection.js';
import { TenantRepository } from '../repositories/TenantRepository.js';
import { Tenant } from '../domain/Tenant.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import {
    GetWorkspaceLlmConfigUseCase,
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from '../usecases/GetWorkspaceLlmConfigUseCase.js';
import { UpdateWorkspaceLlmConfigUseCase } from '../usecases/UpdateWorkspaceLlmConfigUseCase.js';
import { DisconnectCopilotUseCase } from '../usecases/DisconnectCopilotUseCase.js';
import { LoginUserUseCase } from '../usecases/LoginUserUseCase.js';
import { Role } from '../domain/Role.js';

function createInMemoryTenantsCollection() {
    const store = new Map<string, Record<string, unknown>>();

    return {
        store,
        findOne: vi.fn(async (filter: { workspaceId: string }) => {
            const doc = store.get(filter.workspaceId);
            return doc ? structuredClone(doc) : null;
        }),
        updateOne: vi.fn(
            async (
                filter: { workspaceId: string },
                updateDoc: { $set?: Record<string, unknown>; $unset?: Record<string, unknown> },
                options?: { upsert?: boolean }
            ) => {
                const existing = store.get(filter.workspaceId);
                if (!existing && !options?.upsert) {
                    return { acknowledged: true, matchedCount: 0, upsertedCount: 0 };
                }

                const nextDoc: Record<string, unknown> = existing
                    ? structuredClone(existing)
                    : { workspaceId: filter.workspaceId };

                if (updateDoc.$set) {
                    for (const [key, value] of Object.entries(updateDoc.$set)) {
                        nextDoc[key] = structuredClone(value);
                    }
                }

                if (updateDoc.$unset) {
                    for (const key of Object.keys(updateDoc.$unset)) {
                        delete nextDoc[key];
                    }
                }

                store.set(filter.workspaceId, nextDoc);
                return {
                    acknowledged: true,
                    matchedCount: existing ? 1 : 0,
                    upsertedCount: existing ? 0 : 1,
                };
            }
        ),
    };
}

describe('llmRouter (Integration with authMiddleware, tenantGuard & requireRole)', () => {
    let app: express.Express;
    let server: Server;
    let baseUrl: string;
    let catalogServiceMock: {
        listModels: ReturnType<typeof vi.fn>;
    };
    let getConfigUseCaseMock: {
        execute: ReturnType<typeof vi.fn>;
    };
    let updateConfigUseCaseMock: {
        execute: ReturnType<typeof vi.fn>;
    };

    beforeEach(async () => {
        vi.clearAllMocks();

        catalogServiceMock = {
            listModels: vi.fn(),
        };
        getConfigUseCaseMock = {
            execute: vi.fn(),
        };
        updateConfigUseCaseMock = {
            execute: vi.fn(),
        };

        const modelsController = new LLMModelsController(
            catalogServiceMock as unknown as CopilotModelCatalogService
        );
        const configController = new WorkspaceLlmConfigController(
            getConfigUseCaseMock,
            updateConfigUseCaseMock
        );

        app = express();
        app.use(express.json());
        app.use('/api', createLlmRouter(modelsController, configController));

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
            const modelsRes = await fetch(`${baseUrl}/llm/copilot/ws-1/models`);
            expect(modelsRes.status).toBe(401);
            expect((await modelsRes.json()).error).toContain('Unauthorized');
            expect(catalogServiceMock.listModels).not.toHaveBeenCalled();

            const getConfigRes = await fetch(`${baseUrl}/llm/ws-1/config`);
            expect(getConfigRes.status).toBe(401);
            expect(getConfigUseCaseMock.execute).not.toHaveBeenCalled();

            const patchConfigRes = await fetch(`${baseUrl}/llm/ws-1/config`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1234' }),
            });
            expect(patchConfigRes.status).toBe(401);
            expect(updateConfigUseCaseMock.execute).not.toHaveBeenCalled();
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
                role: Role.ADMIN,
                workspaceIds: ['ws-other'],
            });

            const modelsRes = await fetch(`${baseUrl}/llm/copilot/ws-1/models`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(modelsRes.status).toBe(403);
            expect(await modelsRes.json()).toEqual({
                error: 'Forbidden: access to this workspace is denied.',
            });
            expect(catalogServiceMock.listModels).not.toHaveBeenCalled();

            const getConfigRes = await fetch(`${baseUrl}/llm/ws-1/config`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(getConfigRes.status).toBe(403);
            expect(getConfigUseCaseMock.execute).not.toHaveBeenCalled();

            const patchConfigRes = await fetch(`${baseUrl}/llm/ws-1/config`, {
                method: 'PATCH',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1234' }),
            });
            expect(patchConfigRes.status).toBe(403);
            expect(updateConfigUseCaseMock.execute).not.toHaveBeenCalled();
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

    describe('GET /llm/:workspaceId/config', () => {
        const expectedConfigView = {
            workspaceId: 'ws-1',
            llmConfig: {
                provider: 'openai',
                model: 'gpt-4o',
                hasApiKey: true,
                maskedApiKey: '***...9999',
            },
            fallbackLlmConfig: null,
            copilotConnected: false,
        };

        it.each([Role.OPERATOR, Role.VIEWER])(
            'deve retornar 200 para qualquer membro do workspace (%s)',
            async (role) => {
                vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                    sub: 'member-1',
                    email: 'member@acme.com',
                    role,
                    workspaceIds: ['ws-1'],
                });
                getConfigUseCaseMock.execute.mockResolvedValueOnce(expectedConfigView);

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    headers: { Authorization: 'Bearer valid-jwt' },
                });

                expect(res.status).toBe(200);
                expect(getConfigUseCaseMock.execute).toHaveBeenCalledWith('ws-1');
                expect(await res.json()).toEqual(expectedConfigView);
            }
        );

        it('deve retornar 404 quando WorkspaceNotFoundError for lançada', async () => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'member-1',
                email: 'member@acme.com',
                role: Role.VIEWER,
                workspaceIds: ['ws-1'],
            });
            getConfigUseCaseMock.execute.mockRejectedValueOnce(
                new WorkspaceNotFoundError('Workspace "ws-1" not found.')
            );

            const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(404);
            expect(await res.json()).toEqual({ error: 'Workspace "ws-1" not found.' });
        });
    });

    describe('PATCH /llm/:workspaceId/config', () => {
        it.each([Role.OPERATOR, Role.VIEWER])(
            'deve retornar 403 (RBAC) quando usuário com role %s tentar atualizar config',
            async (role) => {
                vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                    sub: 'non-admin-1',
                    email: 'user@acme.com',
                    role,
                    workspaceIds: ['ws-1'],
                });

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1234' }),
                });

                expect(res.status).toBe(403);
                expect(await res.json()).toEqual({ error: 'Forbidden: insufficient permissions.' });
                expect(updateConfigUseCaseMock.execute).not.toHaveBeenCalled();
            }
        );

        describe('como Role.ADMIN', () => {
            beforeEach(() => {
                vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                    sub: 'admin-1',
                    email: 'admin@acme.com',
                    role: Role.ADMIN,
                    workspaceIds: ['ws-1'],
                });
            });

            it('deve retornar 200 ao atualizar configuração com sucesso', async () => {
                const updatedView = {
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
                updateConfigUseCaseMock.execute.mockResolvedValueOnce(updatedView);

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-4o' }),
                });

                expect(res.status).toBe(200);
                expect(updateConfigUseCaseMock.execute).toHaveBeenCalledWith({
                    workspaceId: 'ws-1',
                    provider: 'github-copilot',
                    model: 'gpt-4o',
                    apiKey: undefined,
                });
                expect(await res.json()).toEqual(updatedView);
            });

            it('deve retornar 400 quando use case lançar InvalidWorkspaceLlmConfigError', async () => {
                updateConfigUseCaseMock.execute.mockRejectedValueOnce(
                    new InvalidWorkspaceLlmConfigError('Invalid LLM provider.')
                );

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'unknown', model: 'gpt-4o' }),
                });

                expect(res.status).toBe(400);
                expect(await res.json()).toEqual({ error: 'Invalid LLM provider.' });
            });

            it('deve retornar 404 quando WorkspaceNotFoundError for lançada', async () => {
                updateConfigUseCaseMock.execute.mockRejectedValueOnce(
                    new WorkspaceNotFoundError('Workspace "ws-1" not found.')
                );

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', apiKey: 'sk-1234' }),
                });

                expect(res.status).toBe(404);
                expect(await res.json()).toEqual({ error: 'Workspace "ws-1" not found.' });
            });

            it('deve retornar 412 quando CopilotNotConnectedError for lançada', async () => {
                updateConfigUseCaseMock.execute.mockRejectedValueOnce(
                    new CopilotNotConnectedError(
                        'GitHub Copilot is not connected for workspace "ws-1".'
                    )
                );

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-4o' }),
                });

                expect(res.status).toBe(412);
                expect(await res.json()).toEqual({
                    error: 'GitHub Copilot is not connected for workspace "ws-1".',
                });
            });

            it('deve retornar 502 quando CopilotUpstreamError for lançada', async () => {
                updateConfigUseCaseMock.execute.mockRejectedValueOnce(
                    new CopilotUpstreamError(
                        'GitHub Copilot models request failed with HTTP 503.',
                        503
                    )
                );

                const res = await fetch(`${baseUrl}/llm/ws-1/config`, {
                    method: 'PATCH',
                    headers: {
                        Authorization: 'Bearer valid-jwt',
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-4o' }),
                });

                expect(res.status).toBe(502);
                expect(await res.json()).toEqual({
                    error: 'Failed to retrieve GitHub Copilot models.',
                });
            });
        });
    });
});

describe('E2E HTTP in-process: Copilot Models -> PATCH Config -> GET Config -> Disconnect Fallback', () => {
    const originalFetch = globalThis.fetch;
    const TEST_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    let app: express.Express;
    let server: Server;
    let baseUrl: string;
    let tenantsCollection: ReturnType<typeof createInMemoryTenantsCollection>;
    let tenantRepository: TenantRepository;
    let encryptionService: AESEncryptionService;
    let redisStore: Map<string, string>;
    let authStore: Map<string, CopilotAuth>;
    let deviceAuthService: GitHubDeviceAuthService;

    beforeEach(async () => {
        vi.clearAllMocks();

        tenantsCollection = createInMemoryTenantsCollection();
        vi.mocked(MongoConnection.getDb).mockReturnValue({
            collection: vi.fn().mockReturnValue(tenantsCollection),
        } as any);

        encryptionService = new AESEncryptionService(TEST_ENCRYPTION_KEY);
        tenantRepository = new TenantRepository(encryptionService);

        redisStore = new Map<string, string>();
        authStore = new Map<string, CopilotAuth>();

        const redisMock = {
            get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
            set: vi.fn(async (key: string, value: string) => {
                redisStore.set(key, value);
                return 'OK';
            }),
            del: vi.fn(async (key: string) => (redisStore.delete(key) ? 1 : 0)),
        };

        const copilotAuthRepository: ICopilotAuthRepository = {
            save: vi.fn(async (auth: CopilotAuth) => {
                authStore.set(auth.workspaceId, auth);
            }),
            findByWorkspaceId: vi.fn(async (workspaceId: string) => {
                return authStore.get(workspaceId) ?? null;
            }),
            deleteByWorkspaceId: vi.fn(async (workspaceId: string) => {
                authStore.delete(workspaceId);
            }),
            ensureIndexes: vi.fn(async () => undefined),
        };

        vi.stubGlobal(
            'fetch',
            async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                const url =
                    typeof input === 'string'
                        ? input
                        : input instanceof URL
                          ? input.toString()
                          : input.url;

                if (url === 'https://api.github.com/copilot_internal/v2/token') {
                    return new Response(
                        JSON.stringify({
                            token: 'copilot-session-token-e2e',
                            expires_at: Math.floor(Date.now() / 1000) + 1800,
                            endpoints: { api: 'https://api.githubcopilot.com' },
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                if (url === 'https://api.githubcopilot.com/models') {
                    return new Response(
                        JSON.stringify({
                            data: [
                                {
                                    id: 'gpt-4o',
                                    name: 'GPT-4o',
                                    vendor: 'openai',
                                    model_picker_enabled: true,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'claude-haiku-5.5',
                                    name: 'Claude Haiku 5.5',
                                    vendor: 'Anthropic',
                                    model_picker_enabled: true,
                                    policy: { state: 'enabled' },
                                    supported_endpoints: ['/chat/completions'],
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'gpt-6.1-sol',
                                    name: 'GPT-6.1 Sol',
                                    vendor: 'OpenAI',
                                    model_picker_enabled: true,
                                    policy: { state: 'enabled' },
                                    supported_endpoints: ['/responses'],
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'kimi-k3-base',
                                    name: 'Kimi K3 (GitHub)',
                                    vendor: 'Experimental',
                                    model_picker_enabled: false,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'kimi-k3-copilot',
                                    name: 'Kimi K3 (GitHub)',
                                    vendor: 'Experimental',
                                    model_picker_enabled: false,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'albatross',
                                    name: 'albatross',
                                    vendor: 'Experimental',
                                    model_picker_enabled: false,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'hawk-goshawk',
                                    name: 'Hawk',
                                    vendor: 'Experimental',
                                    model_picker_enabled: false,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: true },
                                    },
                                },
                                {
                                    id: 'text-embedding-3-small',
                                    name: 'Embedding Small',
                                    vendor: 'openai',
                                    model_picker_enabled: false,
                                    capabilities: {
                                        type: 'embeddings',
                                        supports: { tool_calls: false },
                                    },
                                },
                                {
                                    id: 'gpt-chat-no-tools',
                                    name: 'GPT Chat No Tools',
                                    vendor: 'openai',
                                    model_picker_enabled: true,
                                    capabilities: {
                                        type: 'chat',
                                        supports: { tool_calls: false },
                                    },
                                },
                            ],
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    );
                }

                return originalFetch(input, init);
            }
        );

        deviceAuthService = new GitHubDeviceAuthService(
            redisMock as unknown as Redis,
            copilotAuthRepository,
            'e2e-client-id'
        );
        const tokenService = new CopilotTokenService(
            redisMock as unknown as Redis,
            copilotAuthRepository
        );
        const catalogService = new CopilotModelCatalogService(
            tokenService,
            redisMock as unknown as Redis
        );

        const getConfigUseCase = new GetWorkspaceLlmConfigUseCase(
            tenantRepository,
            copilotAuthRepository
        );
        const updateConfigUseCase = new UpdateWorkspaceLlmConfigUseCase(
            tenantRepository,
            catalogService,
            copilotAuthRepository
        );
        const disconnectCopilotUseCase = new DisconnectCopilotUseCase(
            tenantRepository,
            deviceAuthService,
            catalogService
        );

        const modelsController = new LLMModelsController(catalogService);
        const configController = new WorkspaceLlmConfigController(
            getConfigUseCase,
            updateConfigUseCase
        );
        const copilotAuthController = new CopilotAuthController(
            deviceAuthService,
            disconnectCopilotUseCase
        );

        app = express();
        app.use(express.json());
        app.use('/api', createLlmRouter(modelsController, configController));
        app.use('/api', createCopilotAuthRouter(copilotAuthController));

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
        deviceAuthService.dispose();
        vi.unstubAllGlobals();
        await new Promise<void>((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
        });
    });

    it('deve executar o ciclo completo: GET /models -> PATCH /config (RBAC + validação + troca com fallback criptografado) -> GET /config -> DELETE /auth/copilot -> GET /config restaurado', async () => {
        const workspaceId = 'ws-e2e';
        const byokSecret = 'sk-byok-secret-1234';

        await tenantRepository.save(
            new Tenant(
                workspaceId,
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: byokSecret },
                { url: 'https://mcp.acme.com', apiKey: 'mcp-secret-9999' },
                true
            )
        );

        authStore.set(
            workspaceId,
            new CopilotAuth({
                workspaceId,
                userId: 'admin-1',
                githubAccessToken: 'gho_e2e_token',
                githubLogin: 'octocat-e2e',
            })
        );

        const mockJwtAs = (role: Role) => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-e2e',
                email: 'user@acme.com',
                role,
                workspaceIds: [workspaceId],
            });
        };

        // 1. GET /models retorna apenas modelos elegíveis (modelPickerEnabled: true, chat + tool_calls: true, policy enabled)
        mockJwtAs(Role.OPERATOR);
        const modelsRes = await fetch(`${baseUrl}/llm/copilot/${workspaceId}/models`, {
            headers: { Authorization: 'Bearer jwt-operator' },
        });
        expect(modelsRes.status).toBe(200);
        const modelsBody = await modelsRes.json();
        expect(modelsBody).toEqual({
            provider: 'github-copilot',
            workspaceId,
            models: [
                {
                    id: 'gpt-4o',
                    name: 'GPT-4o',
                    vendor: 'openai',
                    modelPickerEnabled: true,
                    capabilities: {
                        type: 'chat',
                        supports: { tool_calls: true },
                    },
                },
                {
                    id: 'claude-haiku-5.5',
                    name: 'Claude Haiku 5.5',
                    vendor: 'Anthropic',
                    modelPickerEnabled: true,
                    policyState: 'enabled',
                    supportedEndpoints: ['/chat/completions'],
                    capabilities: {
                        type: 'chat',
                        supports: { tool_calls: true },
                    },
                },
                {
                    id: 'gpt-6.1-sol',
                    name: 'GPT-6.1 Sol',
                    vendor: 'OpenAI',
                    modelPickerEnabled: true,
                    policyState: 'enabled',
                    supportedEndpoints: ['/responses'],
                    capabilities: {
                        type: 'chat',
                        supports: { tool_calls: true },
                    },
                },
            ],
        });

        // 2. PATCH /config como OPERATOR retorna 403
        const forbiddenPatchRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
            method: 'PATCH',
            headers: {
                Authorization: 'Bearer jwt-operator',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-4o' }),
        });
        expect(forbiddenPatchRes.status).toBe(403);
        expect(await forbiddenPatchRes.json()).toEqual({
            error: 'Forbidden: insufficient permissions.',
        });

        // 3. PATCH /config como ADMIN com modelos inelegíveis (embeddings ou modelPickerEnabled: false) retorna 400
        mockJwtAs(Role.ADMIN);
        for (const ineligibleModel of ['text-embedding-3-small', 'kimi-k3-base']) {
            const ineligiblePatchRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
                method: 'PATCH',
                headers: {
                    Authorization: 'Bearer jwt-admin',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ provider: 'github-copilot', model: ineligibleModel }),
            });
            expect(ineligiblePatchRes.status).toBe(400);
            expect((await ineligiblePatchRes.json()).error).toContain('not available or does not support chat');
        }

        // 4a. PATCH /config como ADMIN aceita modelo /responses elegível (gpt-6.1-sol) e preserva BYOK no fallback
        const solPatchRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
            method: 'PATCH',
            headers: {
                Authorization: 'Bearer jwt-admin',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-6.1-sol' }),
        });
        expect(solPatchRes.status).toBe(200);
        expect(await solPatchRes.json()).toEqual({
            workspaceId,
            llmConfig: {
                provider: 'github-copilot',
                model: 'gpt-6.1-sol',
                hasApiKey: false,
            },
            fallbackLlmConfig: {
                provider: 'openai',
                model: 'gpt-4o-mini',
                hasApiKey: true,
            },
            copilotConnected: true,
        });

        // 4b. PATCH /config como ADMIN com gpt-4o retorna 200 e mantém BYOK criptografado no fallback
        const validPatchRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
            method: 'PATCH',
            headers: {
                Authorization: 'Bearer jwt-admin',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ provider: 'github-copilot', model: 'gpt-4o' }),
        });
        expect(validPatchRes.status).toBe(200);
        const validPatchBody = await validPatchRes.json();
        expect(validPatchBody).toEqual({
            workspaceId,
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

        const storedDocDuringCopilot = tenantsCollection.store.get(workspaceId) as any;
        expect(storedDocDuringCopilot.fallbackLlmConfig.provider).toBe('openai');
        expect(storedDocDuringCopilot.fallbackLlmConfig.apiKey).not.toBe(byokSecret);
        expect(storedDocDuringCopilot.fallbackLlmConfig.apiKey.split(':')).toHaveLength(3);
        expect(
            encryptionService.decrypt(storedDocDuringCopilot.fallbackLlmConfig.apiKey, 'llm')
        ).toBe(byokSecret);

        // 5. GET /config retorna estado seguro sem chave em texto plano
        mockJwtAs(Role.VIEWER);
        const getConfigDuringCopilotRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
            headers: { Authorization: 'Bearer jwt-viewer' },
        });
        expect(getConfigDuringCopilotRes.status).toBe(200);
        const getConfigDuringCopilotText = await getConfigDuringCopilotRes.text();
        expect(getConfigDuringCopilotText).not.toContain(byokSecret);
        expect(JSON.parse(getConfigDuringCopilotText)).toEqual({
            workspaceId,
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

        // 6. DELETE /auth/copilot/:workspaceId aplica fallback automaticamente e desconecta Copilot
        mockJwtAs(Role.ADMIN);
        const disconnectRes = await fetch(`${baseUrl}/auth/copilot/${workspaceId}`, {
            method: 'DELETE',
            headers: { Authorization: 'Bearer jwt-admin' },
        });
        expect(disconnectRes.status).toBe(200);
        expect(await disconnectRes.json()).toEqual({
            status: 'disconnected',
            workspaceId,
            fallbackApplied: true,
            activeLlm: {
                provider: 'openai',
                model: 'gpt-4o-mini',
            },
        });
        expect(authStore.has(workspaceId)).toBe(false);
        expect(redisStore.has(`copilot:models:${workspaceId}`)).toBe(false);

        // 7. GET /config reflete restauração para BYOK e repositório descriptografa chave original
        const restoredGetRes = await fetch(`${baseUrl}/llm/${workspaceId}/config`, {
            headers: { Authorization: 'Bearer jwt-admin' },
        });
        expect(restoredGetRes.status).toBe(200);
        const restoredGetText = await restoredGetRes.text();
        expect(restoredGetText).not.toContain(byokSecret);
        expect(JSON.parse(restoredGetText)).toEqual({
            workspaceId,
            llmConfig: {
                provider: 'openai',
                model: 'gpt-4o-mini',
                hasApiKey: true,
                maskedApiKey: '***...1234',
            },
            fallbackLlmConfig: null,
            copilotConnected: false,
        });

        const restoredTenant = await tenantRepository.findByWorkspaceId(workspaceId);
        expect(restoredTenant?.llmConfig).toEqual({
            provider: 'openai',
            model: 'gpt-4o-mini',
            apiKey: byokSecret,
        });
        expect(restoredTenant?.fallbackLlmConfig).toBeUndefined();
    });
});
