import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Redis } from 'ioredis';
import { GitHubDeviceAuthService, type PublicDeviceSessionState } from './GitHubDeviceAuthService.js';
import type { ICopilotAuthRepository } from '../../domain/ports/ICopilotAuthRepository.js';
import { CopilotAuth } from '../../domain/CopilotAuth.js';

describe('GitHubDeviceAuthService', () => {
    let redisStore: Map<string, { value: string; ttl?: number }>;
    let redisMock: Redis;
    let repoMock: ICopilotAuthRepository;
    let service: GitHubDeviceAuthService;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-07T18:00:00.000Z'));

        redisStore = new Map();
        redisMock = {
            set: vi.fn(async (key: string, value: string, _ex?: string, ttl?: number) => {
                redisStore.set(key, { value, ttl });
                return 'OK';
            }),
            get: vi.fn(async (key: string) => {
                return redisStore.get(key)?.value ?? null;
            }),
            del: vi.fn(async (key: string) => {
                return redisStore.delete(key) ? 1 : 0;
            }),
        } as unknown as Redis;

        repoMock = {
            save: vi.fn().mockResolvedValue(undefined),
            findByWorkspaceId: vi.fn().mockResolvedValue(null),
            deleteByWorkspaceId: vi.fn().mockResolvedValue(undefined),
            ensureIndexes: vi.fn().mockResolvedValue(undefined),
        };

        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        service = new GitHubDeviceAuthService(redisMock, repoMock, 'test-client-id');
    });

    afterEach(() => {
        service.dispose();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('deve iniciar o device flow, salvar sessão no Redis e retornar dados sem deviceCode', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                device_code: 'secret-device-code',
                user_code: 'ABCD-1234',
                verification_uri: 'https://github.com/login/device',
                expires_in: 900,
                interval: 5,
            }),
        });

        const result = await service.startDeviceFlow('ws-1', 'user-1');

        expect(fetchMock).toHaveBeenCalledWith(
            'https://github.com/login/device/code',
            expect.objectContaining({
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ client_id: 'test-client-id', scope: 'read:user' }),
            })
        );

        expect(result.sessionId).toBeTruthy();
        expect(result.userCode).toBe('ABCD-1234');
        expect(result.verificationUri).toBe('https://github.com/login/device');
        expect(result.expiresIn).toBe(900);
        expect(result.interval).toBe(5);
        expect((result as unknown as Record<string, unknown>).deviceCode).toBeUndefined();

        const stored = redisStore.get(`copilot:device:${result.sessionId}`);
        expect(stored).toBeDefined();
        expect(stored?.ttl).toBe(900);
        const parsed = JSON.parse(stored!.value);
        expect(parsed.workspaceId).toBe('ws-1');
        expect(parsed.userId).toBe('user-1');
        expect(parsed.deviceCode).toBe('secret-device-code');
        expect(parsed.status).toBe('pending');
    });

    it('deve lançar erro descritivo se o endpoint de device code falhar ou vier incompleto', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 500,
            json: async () => ({ error: 'server_error', error_description: 'GitHub unavailable' }),
        });

        await expect(service.startDeviceFlow('ws-1')).rejects.toThrow(
            'GitHub device flow initiation failed: GitHub unavailable'
        );

        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({ user_code: 'ONLY-USER' }),
        });

        await expect(service.startDeviceFlow('ws-1')).rejects.toThrow(
            'GitHub device flow response missing required fields'
        );
    });

    it('deve tratar authorization_pending -> slow_down -> sucesso salvando CopilotAuth e emitindo evento sanitizado', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'dev-code-xyz',
                    user_code: 'WXYZ-5678',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 5,
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ error: 'authorization_pending' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ error: 'slow_down' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ access_token: 'gho_secret_token_123', token_type: 'bearer', scope: 'read:user' }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ login: 'octocat' }),
            });

        const { sessionId } = await service.startDeviceFlow('ws-1', 'user-1');
        const emittedEvents: PublicDeviceSessionState[] = [];
        const unsubscribe = service.subscribeSession(sessionId, (state) => {
            emittedEvents.push(state);
        });

        // Tick 1 (5s): authorization_pending
        await vi.advanceTimersByTimeAsync(5000);
        expect(emittedEvents).toHaveLength(0);

        // Tick 2 (5s): slow_down -> intervalo sobe de 5s para 10s
        await vi.advanceTimersByTimeAsync(5000);
        expect(emittedEvents).toHaveLength(0);
        const midSession = JSON.parse(redisStore.get(`copilot:device:${sessionId}`)!.value);
        expect(midSession.interval).toBe(10);

        // Em 5s ainda não deve disparar novo poll por causa do slow_down (+5s = 10s)
        await vi.advanceTimersByTimeAsync(5000);
        expect(fetchMock).toHaveBeenCalledTimes(3);

        // Completa os 10s: sucesso + busca /user
        await vi.advanceTimersByTimeAsync(5000);

        expect(repoMock.save).toHaveBeenCalledTimes(1);
        const savedAuth = vi.mocked(repoMock.save).mock.calls[0][0];
        expect(savedAuth).toBeInstanceOf(CopilotAuth);
        expect(savedAuth.workspaceId).toBe('ws-1');
        expect(savedAuth.userId).toBe('user-1');
        expect(savedAuth.githubAccessToken).toBe('gho_secret_token_123');
        expect(savedAuth.githubLogin).toBe('octocat');

        expect(emittedEvents).toHaveLength(1);
        const finalEvent = emittedEvents[0];
        expect(finalEvent).toEqual({
            sessionId,
            status: 'authorized',
            userCode: 'WXYZ-5678',
            verificationUri: 'https://github.com/login/device',
            expiresAt: expect.any(String),
            githubLogin: 'octocat',
        });
        expect((finalEvent as unknown as Record<string, unknown>).deviceCode).toBeUndefined();
        expect((finalEvent as unknown as Record<string, unknown>).access_token).toBeUndefined();
        expect((finalEvent as unknown as Record<string, unknown>).githubAccessToken).toBeUndefined();

        const storedAfter = redisStore.get(`copilot:device:${sessionId}`);
        expect(storedAfter?.ttl).toBe(300);
        expect(JSON.parse(storedAfter!.value).status).toBe('authorized');

        unsubscribe();
    });

    it('deve marcar sessão como expired ao receber expired_token e encerrar polling', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'dev-code-exp',
                    user_code: 'EXP-0001',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 5,
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ error: 'expired_token' }),
            });

        const { sessionId } = await service.startDeviceFlow('ws-1');
        const listener = vi.fn();
        service.subscribeSession(sessionId, listener);

        await vi.advanceTimersByTimeAsync(5000);

        expect(listener).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId,
                status: 'expired',
                error: 'Device code expired',
            })
        );
        expect(redisStore.get(`copilot:device:${sessionId}`)?.ttl).toBe(300);

        // Não deve fazer novos polls depois de encerrado
        await vi.advanceTimersByTimeAsync(15000);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('deve marcar sessão como error ao receber access_denied', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'dev-code-den',
                    user_code: 'DEN-0001',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 5,
                }),
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    error: 'access_denied',
                    error_description: 'The user has denied your request.',
                }),
            });

        const { sessionId } = await service.startDeviceFlow('ws-1');
        const listener = vi.fn();
        service.subscribeSession(sessionId, listener);

        await vi.advanceTimersByTimeAsync(5000);

        expect(listener).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId,
                status: 'error',
                error: 'The user has denied your request.',
            })
        );
        expect(redisStore.get(`copilot:device:${sessionId}`)?.ttl).toBe(300);
    });

    it('deve continuar polling após erro transitório de rede e concluir quando autorizado', async () => {
        fetchMock
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    device_code: 'dev-code-net',
                    user_code: 'NET-0001',
                    verification_uri: 'https://github.com/login/device',
                    expires_in: 900,
                    interval: 5,
                }),
            })
            .mockRejectedValueOnce(new Error('ECONNRESET'))
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({ access_token: 'gho_recovered_token' }),
            })
            .mockRejectedValueOnce(new Error('GitHub user API down'));

        const { sessionId } = await service.startDeviceFlow('ws-1');
        const listener = vi.fn();
        service.subscribeSession(sessionId, listener);

        await vi.advanceTimersByTimeAsync(5000);
        expect(listener).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5000);
        expect(repoMock.save).toHaveBeenCalledTimes(1);
        expect(listener).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId,
                status: 'authorized',
            })
        );
    });

    it('deve garantir isolamento cross-workspace em getSessionStatus e omitir deviceCode', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                device_code: 'secret-device-code',
                user_code: 'ISO-1111',
                verification_uri: 'https://github.com/login/device',
                expires_in: 900,
                interval: 5,
            }),
        });

        const { sessionId } = await service.startDeviceFlow('ws-1');

        const wrongWorkspace = await service.getSessionStatus(sessionId, 'ws-2');
        expect(wrongWorkspace).toBeNull();

        const missingSession = await service.getSessionStatus('non-existent', 'ws-1');
        expect(missingSession).toBeNull();

        const validSession = await service.getSessionStatus(sessionId, 'ws-1');
        expect(validSession).toEqual({
            sessionId,
            status: 'pending',
            userCode: 'ISO-1111',
            verificationUri: 'https://github.com/login/device',
            expiresAt: expect.any(String),
        });
        expect((validSession as unknown as Record<string, unknown>).deviceCode).toBeUndefined();
    });

    it('deve retornar status de conexão sem vazar githubAccessToken e desconectar corretamente', async () => {
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(null);
        expect(await service.getConnectionStatus('ws-1')).toEqual({ connected: false });

        const updatedAt = new Date('2026-12-07T12:34:56.000Z');
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'gho_super_secret',
                githubLogin: 'dev-user',
                updatedAt,
            })
        );

        const status = await service.getConnectionStatus('ws-1');
        expect(status).toEqual({
            connected: true,
            githubLogin: 'dev-user',
            updatedAt: updatedAt.toISOString(),
        });
        expect((status as Record<string, unknown>).githubAccessToken).toBeUndefined();

        await service.disconnect('ws-1');
        expect(repoMock.deleteByWorkspaceId).toHaveBeenCalledWith('ws-1');
        expect(redisMock.del).toHaveBeenCalledWith('copilot:token:ws-1');
    });
});
