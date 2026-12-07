import crypto from 'crypto';
import { EventEmitter } from 'events';
import type { Redis } from 'ioredis';
import { CopilotAuth } from '../../domain/CopilotAuth.js';
import type { ICopilotAuthRepository } from '../../domain/ports/ICopilotAuthRepository.js';
import { logger } from '../../config/logger.js';

const log = logger.child({ module: 'GitHubDeviceAuthService' });

const GITHUB_DEVICE_CODE_URL = 'https://github.com/login/device/code';
const GITHUB_OAUTH_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_USER_URL = 'https://api.github.com/user';
const DEFAULT_GITHUB_CLIENT_ID = 'Iv1.b507a08c87ecfe98';
const TERMINAL_SESSION_TTL_SECONDS = 300;
const GITHUB_REQUEST_TIMEOUT_MS = 15_000;

export type DeviceSessionStatus = 'pending' | 'authorized' | 'expired' | 'error';

export interface PublicDeviceSessionState {
    sessionId: string;
    status: DeviceSessionStatus;
    userCode: string;
    verificationUri: string;
    expiresAt: string;
    githubLogin?: string;
    error?: string;
}

export interface StartDeviceFlowResult {
    sessionId: string;
    userCode: string;
    verificationUri: string;
    expiresIn: number;
    interval: number;
}

interface StoredDeviceSession {
    sessionId: string;
    workspaceId: string;
    userId?: string;
    deviceCode: string;
    userCode: string;
    verificationUri: string;
    interval: number;
    expiresAt: string;
    status: DeviceSessionStatus;
    githubLogin?: string;
    error?: string;
}

interface GitHubDeviceCodeResponse {
    device_code?: string;
    user_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
    error?: string;
    error_description?: string;
}

interface GitHubAccessTokenResponse {
    access_token?: string;
    token_type?: string;
    scope?: string;
    error?: string;
    error_description?: string;
}

interface GitHubUserResponse {
    login?: string;
}

export class GitHubDeviceAuthService {
    private readonly clientId: string;
    private readonly emitter = new EventEmitter();
    private readonly timers = new Map<string, NodeJS.Timeout>();
    private disposed = false;

    constructor(
        private readonly redis: Redis,
        private readonly copilotAuthRepository: ICopilotAuthRepository,
        clientId?: string
    ) {
        this.clientId = clientId || process.env.GITHUB_COPILOT_CLIENT_ID || DEFAULT_GITHUB_CLIENT_ID;
    }

    async startDeviceFlow(workspaceId: string, userId?: string): Promise<StartDeviceFlowResult> {
        const response = await fetch(GITHUB_DEVICE_CODE_URL, {
            method: 'POST',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                client_id: this.clientId,
                scope: 'read:user',
            }),
            signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
        });

        let data: GitHubDeviceCodeResponse;
        try {
            data = (await response.json()) as GitHubDeviceCodeResponse;
        } catch {
            if (!response.ok) {
                throw new Error(`GitHub device flow initiation failed with HTTP ${response.status}.`);
            }
            throw new Error('GitHub device flow returned invalid JSON response.');
        }

        if (!response.ok) {
            const detail = data.error_description || data.error || `HTTP ${response.status}`;
            throw new Error(`GitHub device flow initiation failed: ${detail}`);
        }

        if (!data.device_code || !data.user_code || !data.verification_uri) {
            throw new Error(
                'GitHub device flow response missing required fields (device_code, user_code, verification_uri).'
            );
        }

        const sessionId = crypto.randomUUID();
        const expiresIn = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 900;
        const interval = typeof data.interval === 'number' && data.interval > 0 ? data.interval : 5;
        const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

        const session: StoredDeviceSession = {
            sessionId,
            workspaceId,
            userId,
            deviceCode: data.device_code,
            userCode: data.user_code,
            verificationUri: data.verification_uri,
            interval,
            expiresAt,
            status: 'pending',
        };

        await this.redis.set(this.sessionKey(sessionId), JSON.stringify(session), 'EX', expiresIn);
        this.schedulePoll(session);

        return {
            sessionId,
            userCode: session.userCode,
            verificationUri: session.verificationUri,
            expiresIn,
            interval,
        };
    }

    async getSessionStatus(sessionId: string, workspaceId: string): Promise<PublicDeviceSessionState | null> {
        const raw = await this.redis.get(this.sessionKey(sessionId));
        if (!raw) {
            return null;
        }

        try {
            const session = JSON.parse(raw) as StoredDeviceSession;
            if (session.workspaceId !== workspaceId) {
                return null;
            }
            return this.toPublicState(session);
        } catch (error) {
            log.warn({ err: error, sessionId }, 'Sessão de Device Flow corrompida no Redis.');
            return null;
        }
    }

    subscribeSession(sessionId: string, listener: (state: PublicDeviceSessionState) => void): () => void {
        const eventName = this.eventKey(sessionId);
        this.emitter.on(eventName, listener);
        return () => {
            this.emitter.off(eventName, listener);
        };
    }

    async getConnectionStatus(
        workspaceId: string
    ): Promise<{ connected: boolean; githubLogin?: string; updatedAt?: string }> {
        const auth = await this.copilotAuthRepository.findByWorkspaceId(workspaceId);
        if (!auth) {
            return { connected: false };
        }

        const result: { connected: boolean; githubLogin?: string; updatedAt?: string } = {
            connected: true,
            updatedAt: auth.updatedAt.toISOString(),
        };
        if (auth.githubLogin) {
            result.githubLogin = auth.githubLogin;
        }
        return result;
    }

    async disconnect(workspaceId: string): Promise<void> {
        await this.copilotAuthRepository.deleteByWorkspaceId(workspaceId);
        await this.redis.del(`copilot:token:${workspaceId}`);
    }

    dispose(): void {
        this.disposed = true;
        for (const timer of this.timers.values()) {
            clearTimeout(timer);
        }
        this.timers.clear();
        this.emitter.removeAllListeners();
    }

    private sessionKey(sessionId: string): string {
        return `copilot:device:${sessionId}`;
    }

    private eventKey(sessionId: string): string {
        return `session:${sessionId}`;
    }

    private toPublicState(session: StoredDeviceSession): PublicDeviceSessionState {
        const publicState: PublicDeviceSessionState = {
            sessionId: session.sessionId,
            status: session.status,
            userCode: session.userCode,
            verificationUri: session.verificationUri,
            expiresAt: session.expiresAt,
        };
        if (session.githubLogin !== undefined) {
            publicState.githubLogin = session.githubLogin;
        }
        if (session.error !== undefined) {
            publicState.error = session.error;
        }
        return publicState;
    }

    private schedulePoll(session: StoredDeviceSession): void {
        const existing = this.timers.get(session.sessionId);
        if (existing) {
            clearTimeout(existing);
            this.timers.delete(session.sessionId);
        }

        if (this.disposed) {
            return;
        }

        const timer = setTimeout(() => {
            this.timers.delete(session.sessionId);
            void this.pollTick(session);
        }, session.interval * 1000);
        timer.unref?.();
        this.timers.set(session.sessionId, timer);
    }

    private async pollTick(session: StoredDeviceSession): Promise<void> {
        if (this.disposed) {
            return;
        }

        const expiresAtMs = new Date(session.expiresAt).getTime();
        if (Date.now() >= expiresAtMs) {
            await this.finalizeSession(session, 'expired', undefined, 'Device code expired');
            return;
        }

        let response: Response;
        let data: GitHubAccessTokenResponse;
        try {
            response = await fetch(GITHUB_OAUTH_TOKEN_URL, {
                method: 'POST',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    client_id: this.clientId,
                    device_code: session.deviceCode,
                    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
                }),
                signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
            });

            if (!response.ok) {
                log.warn(
                    { sessionId: session.sessionId, status: response.status },
                    'Resposta HTTP não-OK durante polling do GitHub Device Flow.'
                );
                await this.retryOrExpire(session, expiresAtMs);
                return;
            }

            data = (await response.json()) as GitHubAccessTokenResponse;
        } catch (error) {
            log.warn(
                { err: error, sessionId: session.sessionId },
                'Erro transitório de rede durante polling do GitHub Device Flow.'
            );
            await this.retryOrExpire(session, expiresAtMs);
            return;
        }

        if (this.disposed) {
            return;
        }

        if (data.access_token) {
            try {
                const githubLogin = await this.fetchGitHubUserLogin(data.access_token);
                const auth = new CopilotAuth({
                    workspaceId: session.workspaceId,
                    userId: session.userId,
                    githubAccessToken: data.access_token,
                    githubLogin,
                });
                await this.copilotAuthRepository.save(auth);
                await this.finalizeSession(session, 'authorized', githubLogin);
            } catch (error) {
                log.error(
                    { err: error, sessionId: session.sessionId, workspaceId: session.workspaceId },
                    'Falha ao persistir credencial GitHub Copilot.'
                );
                await this.finalizeSession(session, 'error', undefined, 'Failed to save GitHub Copilot credentials');
            }
            return;
        }

        if (data.error === 'authorization_pending') {
            await this.retryOrExpire(session, expiresAtMs);
            return;
        }

        if (data.error === 'slow_down') {
            session.interval += 5;
            const remainingTtl = Math.max(1, Math.ceil((expiresAtMs - Date.now()) / 1000));
            try {
                await this.redis.set(this.sessionKey(session.sessionId), JSON.stringify(session), 'EX', remainingTtl);
            } catch (error) {
                log.warn({ err: error, sessionId: session.sessionId }, 'Falha ao atualizar intervalo no Redis.');
            }
            await this.retryOrExpire(session, expiresAtMs);
            return;
        }

        if (data.error === 'expired_token') {
            await this.finalizeSession(session, 'expired', undefined, 'Device code expired');
            return;
        }

        if (data.error) {
            await this.finalizeSession(session, 'error', undefined, data.error_description || data.error);
            return;
        }

        log.warn({ sessionId: session.sessionId }, 'Resposta inesperada sem token ou erro durante polling.');
        await this.retryOrExpire(session, expiresAtMs);
    }

    private async retryOrExpire(session: StoredDeviceSession, expiresAtMs: number): Promise<void> {
        if (Date.now() >= expiresAtMs) {
            await this.finalizeSession(session, 'expired', undefined, 'Device code expired');
            return;
        }
        this.schedulePoll(session);
    }

    private async finalizeSession(
        session: StoredDeviceSession,
        status: Exclude<DeviceSessionStatus, 'pending'>,
        githubLogin?: string,
        error?: string
    ): Promise<void> {
        session.status = status;
        if (githubLogin !== undefined) {
            session.githubLogin = githubLogin;
        }
        if (error !== undefined) {
            session.error = error;
        }

        try {
            await this.redis.set(
                this.sessionKey(session.sessionId),
                JSON.stringify(session),
                'EX',
                TERMINAL_SESSION_TTL_SECONDS
            );
        } catch (redisErr) {
            log.error(
                { err: redisErr, sessionId: session.sessionId },
                'Erro ao salvar estado final da sessão de Device Flow no Redis.'
            );
        }

        this.emitter.emit(this.eventKey(session.sessionId), this.toPublicState(session));
    }

    private async fetchGitHubUserLogin(accessToken: string): Promise<string | undefined> {
        try {
            const response = await fetch(GITHUB_USER_URL, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/vnd.github+json',
                    'User-Agent': 'support-agent',
                },
                signal: AbortSignal.timeout(GITHUB_REQUEST_TIMEOUT_MS),
            });

            if (!response.ok) {
                return undefined;
            }

            const data = (await response.json()) as GitHubUserResponse;
            if (typeof data.login === 'string' && data.login.trim().length > 0) {
                return data.login.trim();
            }
            return undefined;
        } catch {
            return undefined;
        }
    }
}
