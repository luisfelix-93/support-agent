import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type { Redis } from 'ioredis';

vi.mock('../usecases/LoginUserUseCase.js', () => ({
    LoginUserUseCase: {
        verify: vi.fn(),
    },
}));

import { createCopilotAuthRouter } from './copilotAuthRouter.js';
import { CopilotAuthController } from '../controllers/CopilotAuthController.js';
import { GitHubDeviceAuthService } from '../infrastructure/llm/GitHubDeviceAuthService.js';
import type { CopilotModelCatalogService } from '../infrastructure/llm/CopilotModelCatalogService.js';
import { DisconnectCopilotUseCase } from '../usecases/DisconnectCopilotUseCase.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import { Tenant } from '../domain/Tenant.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import { LoginUserUseCase } from '../usecases/LoginUserUseCase.js';
import { Role } from '../domain/Role.js';

interface ParsedSseEvent {
    event: string;
    data: Record<string, unknown>;
}

function parseSsePayload(raw: string): ParsedSseEvent[] {
    const blocks = raw
        .split('\n\n')
        .map((block) => block.trim())
        .filter((block) => block.length > 0 && !block.startsWith(':'));

    const events: ParsedSseEvent[] = [];
    for (const block of blocks) {
        let event = 'message';
        let dataLine = '';
        for (const line of block.split('\n')) {
            if (line.startsWith('event:')) {
                event = line.slice('event:'.length).trim();
            } else if (line.startsWith('data:')) {
                dataLine += line.slice('data:'.length).trim();
            }
        }
        if (dataLine) {
            events.push({
                event,
                data: JSON.parse(dataLine) as Record<string, unknown>,
            });
        }
    }
    return events;
}

describe('copilotAuthRouter (Integration with authMiddleware & tenantGuard)', () => {
    const originalFetch = globalThis.fetch;

    let app: express.Express;
    let server: Server;
    let baseUrl: string;
    let redisStore: Map<string, string>;
    let authStore: Map<string, CopilotAuth>;
    let redisMock: {
        get: ReturnType<typeof vi.fn>;
        set: ReturnType<typeof vi.fn>;
        del: ReturnType<typeof vi.fn>;
    };
    let copilotAuthRepoMock: ICopilotAuthRepository;
    let deviceAuthService: GitHubDeviceAuthService;
    let githubFetchMock: ReturnType<typeof vi.fn<(...args: any[]) => Promise<any>>>;

    beforeEach(async () => {
        vi.clearAllMocks();

        redisStore = new Map<string, string>();
        authStore = new Map<string, CopilotAuth>();

        redisMock = {
            get: vi.fn(async (key: string) => redisStore.get(key) ?? null),
            set: vi.fn(async (key: string, value: string) => {
                redisStore.set(key, value);
                return 'OK';
            }),
            del: vi.fn(async (key: string) => {
                const existed = redisStore.delete(key);
                return existed ? 1 : 0;
            }),
        };

        copilotAuthRepoMock = {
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

        githubFetchMock = vi.fn();
        vi.stubGlobal(
            'fetch',
            (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
                const url =
                    typeof input === 'string'
                        ? input
                        : input instanceof URL
                          ? input.toString()
                          : input.url;

                if (url.startsWith('https://github.com/') || url.startsWith('https://api.github.com/')) {
                    return githubFetchMock(url, init);
                }

                return originalFetch(input, init);
            }
        );

        deviceAuthService = new GitHubDeviceAuthService(
            redisMock as unknown as Redis,
            copilotAuthRepoMock,
            'test-client-id'
        );
        const controller = new CopilotAuthController(deviceAuthService);

        app = express();
        app.use(express.json());
        app.use('/api', createCopilotAuthRouter(controller));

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

    describe('Autenticação (401 Unauthorized)', () => {
        it('deve retornar 401 quando header Authorization Bearer estiver ausente', async () => {
            const endpoints: Array<{ method: string; path: string }> = [
                { method: 'POST', path: '/auth/copilot/ws-1/device' },
                { method: 'GET', path: '/auth/copilot/ws-1/device/sess-1/status' },
                { method: 'GET', path: '/auth/copilot/ws-1/device/sess-1/events' },
                { method: 'GET', path: '/auth/copilot/ws-1/status' },
                { method: 'DELETE', path: '/auth/copilot/ws-1' },
            ];

            for (const endpoint of endpoints) {
                const res = await fetch(`${baseUrl}${endpoint.path}`, { method: endpoint.method });
                expect(res.status).toBe(401);
                const body = await res.json();
                expect(body.error).toContain('Unauthorized');
            }
        });

        it('deve retornar 401 quando o token JWT for inválido ou expirado', async () => {
            vi.mocked(LoginUserUseCase.verify).mockRejectedValue(new Error('Invalid JWT'));

            const res = await fetch(`${baseUrl}/auth/copilot/ws-1/status`, {
                headers: { Authorization: 'Bearer invalid-token' },
            });

            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toBe('Unauthorized: invalid or expired token.');
        });
    });

    describe('Isolamento Multi-tenant / tenantGuard (403 Forbidden)', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'dev@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-other'],
            });
        });

        it('deve retornar 403 quando JWT do usuário não contiver o workspaceId da rota', async () => {
            const endpoints: Array<{ method: string; path: string }> = [
                { method: 'POST', path: '/auth/copilot/ws-1/device' },
                { method: 'GET', path: '/auth/copilot/ws-1/device/sess-1/status' },
                { method: 'GET', path: '/auth/copilot/ws-1/device/sess-1/events' },
                { method: 'GET', path: '/auth/copilot/ws-1/status' },
                { method: 'DELETE', path: '/auth/copilot/ws-1' },
            ];

            for (const endpoint of endpoints) {
                const res = await fetch(`${baseUrl}${endpoint.path}`, {
                    method: endpoint.method,
                    headers: { Authorization: 'Bearer valid-jwt' },
                });

                expect(res.status).toBe(403);
                const body = await res.json();
                expect(body.error).toBe('Forbidden: access to this workspace is denied.');
            }
        });
    });

    describe('RBAC / requireRole (403 Forbidden)', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'viewer-1',
                email: 'viewer@acme.com',
                role: Role.VIEWER,
                workspaceIds: ['ws-1'],
            });
        });

        it('deve retornar 403 quando usuário com role VIEWER tentar POST .../device ou DELETE .../:workspaceId', async () => {
            const postRes = await fetch(`${baseUrl}/auth/copilot/ws-1/device`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(postRes.status).toBe(403);
            expect(await postRes.json()).toEqual({ error: 'Forbidden: insufficient permissions.' });
            expect(githubFetchMock).not.toHaveBeenCalled();

            const deleteRes = await fetch(`${baseUrl}/auth/copilot/ws-1`, {
                method: 'DELETE',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(deleteRes.status).toBe(403);
            expect(await deleteRes.json()).toEqual({ error: 'Forbidden: insufficient permissions.' });
            expect(copilotAuthRepoMock.deleteByWorkspaceId).not.toHaveBeenCalled();
        });

        it('deve permitir leitura de status para usuário com role VIEWER no workspace autorizado', async () => {
            const statusRes = await fetch(`${baseUrl}/auth/copilot/ws-1/status`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(statusRes.status).toBe(200);
            expect(await statusRes.json()).toEqual({ connected: false });
        });
    });

    describe('Fluxo Device Auth e Gerenciamento de Conexão', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'dev@acme.com',
                role: Role.ADMIN,
                workspaceIds: ['ws-1', 'ws-2'],
            });
        });

        it('POST /auth/copilot/:workspaceId/device deve retornar 201 com dados públicos da sessão', async () => {
            githubFetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'secret-device-code-123',
                    user_code: 'ABCD-1234',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 5,
                }),
            });

            const res = await fetch(`${baseUrl}/auth/copilot/ws-1/device`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(201);
            const body = await res.json();
            expect(body).toEqual({
                sessionId: expect.any(String),
                userCode: 'ABCD-1234',
                verificationUri: 'https://github.com/login/device',
                expiresIn: 900,
                interval: 5,
            });
            expect(body.deviceCode).toBeUndefined();
            expect(body.device_code).toBeUndefined();
        });

        it('GET /auth/copilot/:workspaceId/device/:sessionId/status deve retornar 200 sanitizado e 404 para sessão inexistente ou cross-workspace', async () => {
            githubFetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'secret-device-code-456',
                    user_code: 'WXYZ-9876',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 600,
                    interval: 5,
                }),
            });

            const startRes = await fetch(`${baseUrl}/auth/copilot/ws-1/device`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(startRes.status).toBe(201);
            const { sessionId } = (await startRes.json()) as { sessionId: string };

            // 200 com estado sanitizado no workspace dono
            const statusRes = await fetch(
                `${baseUrl}/auth/copilot/ws-1/device/${sessionId}/status`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );
            expect(statusRes.status).toBe(200);
            const statusBody = await statusRes.json();
            expect(statusBody).toEqual({
                sessionId,
                status: 'pending',
                userCode: 'WXYZ-9876',
                verificationUri: 'https://github.com/login/device',
                expiresAt: expect.any(String),
            });
            expect(statusBody.deviceCode).toBeUndefined();
            expect(statusBody.access_token).toBeUndefined();
            expect(statusBody.githubAccessToken).toBeUndefined();

            // 404 quando sessão não existe
            const missingRes = await fetch(
                `${baseUrl}/auth/copilot/ws-1/device/non-existent-session/status`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );
            expect(missingRes.status).toBe(404);

            // 404 quando sessão pertence a outro workspace (mesmo usuário autorizado em ambos)
            const crossWorkspaceRes = await fetch(
                `${baseUrl}/auth/copilot/ws-2/device/${sessionId}/status`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );
            expect(crossWorkspaceRes.status).toBe(404);
        });

        it('GET /auth/copilot/:workspaceId/device/:sessionId/events deve enviar SSE text/event-stream, transicionar pending -> authorized e encerrar sem vazar segredos', async () => {
            githubFetchMock.mockImplementation(async (url: string) => {
                if (url === 'https://github.com/login/device/code') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            device_code: 'secret-device-code-sse',
                            user_code: 'SSE1-2026',
                            verification_uri: 'https://github.com/login/device',
                            expires_in: 60,
                            interval: 0.05,
                        }),
                    };
                }

                if (url === 'https://github.com/login/oauth/access_token') {
                    const tokenCalls = githubFetchMock.mock.calls.filter(
                        ([calledUrl]) => calledUrl === 'https://github.com/login/oauth/access_token'
                    ).length;

                    if (tokenCalls === 1) {
                        return {
                            ok: true,
                            status: 200,
                            json: async () => ({ error: 'authorization_pending' }),
                        };
                    }

                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            access_token: 'gho_super_secret_token_999',
                            token_type: 'bearer',
                            scope: 'read:user',
                        }),
                    };
                }

                if (url === 'https://api.github.com/user') {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({ login: 'octocat-sse' }),
                    };
                }

                throw new Error(`Unexpected URL: ${url}`);
            });

            const startRes = await fetch(`${baseUrl}/auth/copilot/ws-1/device`, {
                method: 'POST',
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(startRes.status).toBe(201);
            const { sessionId } = (await startRes.json()) as { sessionId: string };

            const sseRes = await fetch(
                `${baseUrl}/auth/copilot/ws-1/device/${sessionId}/events`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );

            expect(sseRes.status).toBe(200);
            expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
            expect(sseRes.headers.get('cache-control')).toContain('no-cache');

            const reader = sseRes.body!.getReader();
            const decoder = new TextDecoder();
            let rawStream = '';

            while (true) {
                const { value, done } = await reader.read();
                if (done) {
                    break;
                }
                rawStream += decoder.decode(value, { stream: true });
            }
            rawStream += decoder.decode();

            // Não deve vazar deviceCode nem access_token no stream
            expect(rawStream).not.toContain('deviceCode');
            expect(rawStream).not.toContain('secret-device-code-sse');
            expect(rawStream).not.toContain('access_token');
            expect(rawStream).not.toContain('gho_super_secret_token_999');

            const events = parseSsePayload(rawStream);
            expect(events.length).toBeGreaterThanOrEqual(2);
            expect(events[0]).toEqual({
                event: 'status',
                data: {
                    sessionId,
                    status: 'pending',
                    userCode: 'SSE1-2026',
                    verificationUri: 'https://github.com/login/device',
                    expiresAt: expect.any(String),
                },
            });
            expect(events[events.length - 1]).toEqual({
                event: 'status',
                data: {
                    sessionId,
                    status: 'authorized',
                    userCode: 'SSE1-2026',
                    verificationUri: 'https://github.com/login/device',
                    expiresAt: expect.any(String),
                    githubLogin: 'octocat-sse',
                },
            });

            expect(copilotAuthRepoMock.save).toHaveBeenCalledTimes(1);
        });

        it('GET /auth/copilot/:workspaceId/status deve retornar 200 com status desconectado e conectado', async () => {
            const disconnectedRes = await fetch(`${baseUrl}/auth/copilot/ws-1/status`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(disconnectedRes.status).toBe(200);
            expect(await disconnectedRes.json()).toEqual({ connected: false });

            const updatedAt = new Date('2026-12-07T18:00:00.000Z');
            authStore.set(
                'ws-1',
                new CopilotAuth({
                    workspaceId: 'ws-1',
                    userId: 'user-1',
                    githubAccessToken: 'gho_secret_stored',
                    githubLogin: 'copilot-user',
                    updatedAt,
                })
            );

            const connectedRes = await fetch(`${baseUrl}/auth/copilot/ws-1/status`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(connectedRes.status).toBe(200);
            const connectedBody = await connectedRes.json();
            expect(connectedBody).toEqual({
                connected: true,
                githubLogin: 'copilot-user',
                updatedAt: updatedAt.toISOString(),
            });
            expect(connectedBody.githubAccessToken).toBeUndefined();
        });

        it('DELETE /auth/copilot/:workspaceId deve retornar 200 e limpar credencial e cache', async () => {
            authStore.set(
                'ws-1',
                new CopilotAuth({
                    workspaceId: 'ws-1',
                    githubAccessToken: 'gho_to_delete',
                    githubLogin: 'copilot-user',
                })
            );
            redisStore.set('copilot:token:ws-1', JSON.stringify({ token: 'cached-token' }));

            const res = await fetch(`${baseUrl}/auth/copilot/ws-1`, {
                method: 'DELETE',
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({
                status: 'disconnected',
                workspaceId: 'ws-1',
            });
            expect(copilotAuthRepoMock.deleteByWorkspaceId).toHaveBeenCalledWith('ws-1');
            expect(redisMock.del).toHaveBeenCalledWith('copilot:token:ws-1');
            expect(authStore.has('ws-1')).toBe(false);
            expect(redisStore.has('copilot:token:ws-1')).toBe(false);
        });
    });

    describe('DELETE /auth/copilot/:workspaceId integrado com DisconnectCopilotUseCase', () => {
        let integratedServer: Server;
        let integratedBaseUrl: string;
        let tenantStore: Map<string, Tenant>;
        let tenantRepoMock: ITenantRepository;
        let catalogServiceMock: Pick<CopilotModelCatalogService, 'invalidateCache'>;

        beforeEach(async () => {
            tenantStore = new Map<string, Tenant>();

            tenantRepoMock = {
                findByWorkspaceId: vi.fn(async (workspaceId: string) => {
                    return tenantStore.get(workspaceId) ?? null;
                }),
                save: vi.fn(async (tenant: Tenant) => {
                    tenantStore.set(tenant.workspaceId, tenant);
                }),
                updateLlmConfig: vi.fn(async (workspaceId, llmConfig, fallbackLlmConfig) => {
                    const existing = tenantStore.get(workspaceId);
                    if (!existing) {
                        return false;
                    }
                    const nextFallback =
                        fallbackLlmConfig === null
                            ? undefined
                            : (fallbackLlmConfig ?? existing.fallbackLlmConfig);
                    tenantStore.set(
                        workspaceId,
                        new Tenant(
                            existing.workspaceId,
                            llmConfig,
                            existing.mcpConfig,
                            existing.isActive,
                            existing.mcpServers,
                            nextFallback
                        )
                    );
                    return true;
                }),
            };

            catalogServiceMock = {
                invalidateCache: vi.fn(async (workspaceId: string) => {
                    redisStore.delete(`copilot:models:${workspaceId}`);
                }),
            };

            const disconnectUseCase = new DisconnectCopilotUseCase(
                tenantRepoMock,
                deviceAuthService,
                catalogServiceMock
            );
            const controller = new CopilotAuthController(deviceAuthService, disconnectUseCase);

            const integratedApp = express();
            integratedApp.use(express.json());
            integratedApp.use('/api', createCopilotAuthRouter(controller));

            await new Promise<void>((resolve) => {
                integratedServer = integratedApp.listen(0, () => {
                    const addr = integratedServer.address();
                    if (addr && typeof addr === 'object') {
                        integratedBaseUrl = `http://127.0.0.1:${addr.port}/api`;
                    }
                    resolve();
                });
            });

            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'admin-1',
                email: 'admin@acme.com',
                role: Role.ADMIN,
                workspaceIds: ['ws-1'],
            });
        });

        afterEach(async () => {
            await new Promise<void>((resolve) => {
                integratedServer.closeAllConnections?.();
                integratedServer.close(() => resolve());
            });
        });

        it('deve retornar 409 Conflict quando workspace estiver ativo em github-copilot sem fallback', async () => {
            tenantStore.set(
                'ws-1',
                new Tenant(
                    'ws-1',
                    { provider: 'github-copilot', model: 'gpt-4o' },
                    { url: 'https://mcp.acme.com', apiKey: '' },
                    true
                )
            );
            authStore.set(
                'ws-1',
                new CopilotAuth({
                    workspaceId: 'ws-1',
                    githubAccessToken: 'gho_keep_me',
                    githubLogin: 'copilot-user',
                })
            );
            redisStore.set('copilot:token:ws-1', 'cached-token');

            const res = await fetch(`${integratedBaseUrl}/auth/copilot/ws-1`, {
                method: 'DELETE',
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(409);
            expect(await res.json()).toEqual({
                error: 'Cannot disconnect GitHub Copilot because it is the active provider and no fallback LLM configuration is available.',
            });
            expect(copilotAuthRepoMock.deleteByWorkspaceId).not.toHaveBeenCalled();
            expect(authStore.has('ws-1')).toBe(true);
            expect(redisStore.has('copilot:token:ws-1')).toBe(true);
        });

        it('deve retornar 200 OK com fallbackApplied: true e activeLlm quando houver fallback configurado', async () => {
            tenantStore.set(
                'ws-1',
                new Tenant(
                    'ws-1',
                    { provider: 'github-copilot', model: 'gpt-4o' },
                    { url: 'https://mcp.acme.com', apiKey: '' },
                    true,
                    undefined,
                    { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-byok-backup' }
                )
            );
            authStore.set(
                'ws-1',
                new CopilotAuth({
                    workspaceId: 'ws-1',
                    githubAccessToken: 'gho_to_disconnect',
                    githubLogin: 'copilot-user',
                })
            );
            redisStore.set('copilot:token:ws-1', 'cached-token');
            redisStore.set('copilot:models:ws-1', '[]');

            const res = await fetch(`${integratedBaseUrl}/auth/copilot/ws-1`, {
                method: 'DELETE',
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({
                status: 'disconnected',
                workspaceId: 'ws-1',
                fallbackApplied: true,
                activeLlm: {
                    provider: 'openai',
                    model: 'gpt-4o-mini',
                },
            });
            expect(tenantRepoMock.updateLlmConfig).toHaveBeenCalledWith(
                'ws-1',
                { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-byok-backup' },
                null
            );
            expect(catalogServiceMock.invalidateCache).toHaveBeenCalledWith('ws-1');
            expect(authStore.has('ws-1')).toBe(false);
            expect(redisStore.has('copilot:token:ws-1')).toBe(false);
            expect(redisStore.has('copilot:models:ws-1')).toBe(false);
            expect(tenantStore.get('ws-1')?.llmConfig).toEqual({
                provider: 'openai',
                model: 'gpt-4o-mini',
                apiKey: 'sk-byok-backup',
            });
            expect(tenantStore.get('ws-1')?.fallbackLlmConfig).toBeUndefined();
        });
    });
});
