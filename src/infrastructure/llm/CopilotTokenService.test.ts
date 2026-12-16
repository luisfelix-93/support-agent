import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Redis } from 'ioredis';
import { CopilotTokenService, CopilotNotConnectedError } from './CopilotTokenService.js';
import type { ICopilotAuthRepository } from '../../domain/ports/ICopilotAuthRepository.js';
import { CopilotAuth } from '../../domain/CopilotAuth.js';

describe('CopilotTokenService', () => {
    let redisStore: Map<string, { value: string; ttl?: number }>;
    let redisMock: Redis;
    let repoMock: ICopilotAuthRepository;
    let service: CopilotTokenService;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-07T18:00:00.000Z'));

        redisStore = new Map();
        redisMock = {
            get: vi.fn(async (key: string) => redisStore.get(key)?.value ?? null),
            set: vi.fn(async (key: string, value: string, _ex?: string, ttl?: number) => {
                redisStore.set(key, { value, ttl });
                return 'OK';
            }),
            del: vi.fn(async (key: string) => (redisStore.delete(key) ? 1 : 0)),
        } as unknown as Redis;

        repoMock = {
            save: vi.fn().mockResolvedValue(undefined),
            findByWorkspaceId: vi.fn().mockResolvedValue(null),
            deleteByWorkspaceId: vi.fn().mockResolvedValue(undefined),
            ensureIndexes: vi.fn().mockResolvedValue(undefined),
        };

        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        service = new CopilotTokenService(redisMock, repoMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('deve retornar token do cache Redis quando ainda estiver válido (expiresAt > now + 60)', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        const cached = {
            token: 'cached-copilot-token',
            apiEndpoint: 'https://api.individual.githubcopilot.com',
            expiresAt: nowSeconds + 300,
        };
        redisStore.set('copilot:token:ws-1', { value: JSON.stringify(cached) });

        const result = await service.getCopilotToken('ws-1');

        expect(result).toEqual(cached);
        expect(repoMock.findByWorkspaceId).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('deve renovar token quando cache estiver próximo de expirar (expiresAt <= now + 60) ou corrompido', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        redisStore.set('copilot:token:ws-1', {
            value: JSON.stringify({
                token: 'expiring-token',
                apiEndpoint: 'https://api.githubcopilot.com',
                expiresAt: nowSeconds + 30,
            }),
        });

        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_valid_access_token',
            })
        );

        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                token: 'fresh-copilot-token',
                expires_at: nowSeconds + 1800,
                endpoints: { api: 'https://api.business.githubcopilot.com' },
            }),
        });

        const result = await service.getCopilotToken('ws-1');

        expect(result).toEqual({
            token: 'fresh-copilot-token',
            apiEndpoint: 'https://api.business.githubcopilot.com',
            expiresAt: nowSeconds + 1800,
        });
        expect(fetchMock).toHaveBeenCalledWith(
            'https://api.github.com/copilot_internal/v2/token',
            expect.objectContaining({
                method: 'GET',
                headers: {
                    Authorization: 'token ghu_valid_access_token',
                    Accept: 'application/json',
                    'Editor-Version': 'vscode/1.106.3',
                    'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                    'User-Agent': 'GitHubCopilotChat/0.35.0',
                },
                signal: expect.any(AbortSignal),
            })
        );

        const stored = redisStore.get('copilot:token:ws-1');
        expect(stored?.ttl).toBe(1680);
    });

    it('deve ignorar JSON corrompido no cache Redis e buscar token novo', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        redisStore.set('copilot:token:ws-1', { value: '{invalid-json' });

        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_123',
            })
        );

        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                token: 'new-token',
            }),
        });

        const result = await service.getCopilotToken('ws-1');

        expect(result).toEqual({
            token: 'new-token',
            apiEndpoint: 'https://api.githubcopilot.com',
            expiresAt: nowSeconds + 1800,
        });
    });

    it('deve lançar CopilotNotConnectedError quando workspace não tiver credencial salva', async () => {
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(null);

        await expect(service.getCopilotToken('ws-missing')).rejects.toThrow(CopilotNotConnectedError);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('deve aplicar TTL mínimo de 30 segundos quando expires_at estiver próximo', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValueOnce(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_123',
            })
        );

        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                token: 'short-lived-token',
                expires_at: nowSeconds + 90,
            }),
        });

        await service.getCopilotToken('ws-1');

        const stored = redisStore.get('copilot:token:ws-1');
        expect(stored?.ttl).toBe(30);
    });

    it('deve lançar erro informando reconexão quando GitHub retornar 401 ou 403', async () => {
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValue(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_revoked',
            })
        );

        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 401,
        });

        await expect(service.getCopilotToken('ws-1')).rejects.toThrow(/401.*reconnect/i);

        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 403,
        });

        await expect(service.getCopilotToken('ws-1')).rejects.toThrow(/403.*reconnect/i);
    });

    it('deve lançar erro descritivo quando GitHub retornar erro HTTP 5xx ou payload inválido', async () => {
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValue(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_123',
            })
        );

        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 503,
        });

        await expect(service.getCopilotToken('ws-1')).rejects.toThrow(/503/);

        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({ endpoints: { api: 'https://api.githubcopilot.com' } }),
        });

        await expect(service.getCopilotToken('ws-1')).rejects.toThrow(/token/i);
    });

    it('deve remover token do cache Redis ao chamar invalidateToken', async () => {
        redisStore.set('copilot:token:ws-1', { value: 'cached' });

        await service.invalidateToken('ws-1');

        expect(redisMock.del).toHaveBeenCalledWith('copilot:token:ws-1');
        expect(redisStore.has('copilot:token:ws-1')).toBe(false);
    });

    it('deve validar apiEndpoint e usar fallback seguro quando host ou protocolo não for githubcopilot.com HTTPS', async () => {
        const nowSeconds = Math.floor(Date.now() / 1000);
        vi.mocked(repoMock.findByWorkspaceId).mockResolvedValue(
            new CopilotAuth({
                workspaceId: 'ws-1',
                githubAccessToken: 'ghu_123',
            })
        );

        const untrustedEndpoints = [
            'http://api.githubcopilot.com',
            'https://evil.com/steal',
            'https://evilgithubcopilot.com',
            'https://api.githubcopilot.com.evil.com',
            'not-a-url',
        ];

        for (const badEndpoint of untrustedEndpoints) {
            redisStore.clear();
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    token: 'tok-safe',
                    expires_at: nowSeconds + 1800,
                    endpoints: { api: badEndpoint },
                }),
            });

            const result = await service.getCopilotToken('ws-1');
            expect(result.apiEndpoint).toBe('https://api.githubcopilot.com');
        }
    });
});
