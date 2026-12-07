import type { Redis } from 'ioredis';
import type { ICopilotAuthRepository } from '../../domain/ports/ICopilotAuthRepository.js';

const COPILOT_TOKEN_URL = 'https://api.github.com/copilot_internal/v2/token';
const DEFAULT_COPILOT_API_ENDPOINT = 'https://api.githubcopilot.com';
const COPILOT_EDITOR_VERSION = 'vscode/1.96.0';
const COPILOT_PLUGIN_VERSION = 'copilot-chat/0.24.0';
const COPILOT_USER_AGENT = 'GitHubCopilotChat/0.24.0';
const CACHE_EXPIRY_BUFFER_SECONDS = 60;
const REDIS_TTL_BUFFER_SECONDS = 120;
const MIN_REDIS_TTL_SECONDS = 30;
const DEFAULT_TOKEN_LIFETIME_SECONDS = 1800;
const COPILOT_TOKEN_TIMEOUT_MS = 15_000;

export class CopilotNotConnectedError extends Error {
    constructor(message = 'GitHub Copilot is not connected for this workspace.') {
        super(message);
        this.name = 'CopilotNotConnectedError';
    }
}

export type CopilotTokenInfo = {
    token: string;
    apiEndpoint: string;
    expiresAt: number;
};

export interface ICopilotTokenProvider {
    getCopilotToken(workspaceId: string): Promise<CopilotTokenInfo>;
    invalidateToken(workspaceId: string): Promise<void>;
}

interface GitHubCopilotTokenResponse {
    token?: string;
    expires_at?: number;
    endpoints?: {
        api?: string;
    };
}

export class CopilotTokenService implements ICopilotTokenProvider {
    constructor(
        private readonly redis: Redis,
        private readonly copilotAuthRepository: ICopilotAuthRepository
    ) {}

    async getCopilotToken(workspaceId: string): Promise<CopilotTokenInfo> {
        const cacheKey = this.tokenCacheKey(workspaceId);
        const cachedRaw = await this.redis.get(cacheKey);
        const nowSeconds = Math.floor(Date.now() / 1000);

        if (cachedRaw) {
            const cached = this.parseCachedToken(cachedRaw);
            if (cached && cached.expiresAt > nowSeconds + CACHE_EXPIRY_BUFFER_SECONDS) {
                return cached;
            }
        }

        const auth = await this.copilotAuthRepository.findByWorkspaceId(workspaceId);
        if (!auth) {
            throw new CopilotNotConnectedError(
                `GitHub Copilot is not connected for workspace "${workspaceId}".`
            );
        }

        const response = await fetch(COPILOT_TOKEN_URL, {
            method: 'GET',
            headers: {
                Authorization: `token ${auth.githubAccessToken}`,
                Accept: 'application/json',
                'Editor-Version': COPILOT_EDITOR_VERSION,
                'Editor-Plugin-Version': COPILOT_PLUGIN_VERSION,
                'User-Agent': COPILOT_USER_AGENT,
            },
            signal: AbortSignal.timeout(COPILOT_TOKEN_TIMEOUT_MS),
        });

        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                throw new Error(
                    `GitHub Copilot token exchange failed with HTTP ${response.status}: GitHub token is invalid or expired and needs to be reconnected.`
                );
            }
            throw new Error(`GitHub Copilot token exchange failed with HTTP ${response.status}.`);
        }

        let data: GitHubCopilotTokenResponse;
        try {
            data = (await response.json()) as GitHubCopilotTokenResponse;
        } catch {
            throw new Error('GitHub Copilot token exchange returned invalid JSON response.');
        }

        if (!data || typeof data.token !== 'string' || data.token.trim() === '') {
            throw new Error('GitHub Copilot token exchange response missing required field "token".');
        }

        const currentSeconds = Math.floor(Date.now() / 1000);
        const expiresAt =
            typeof data.expires_at === 'number' && Number.isFinite(data.expires_at)
                ? data.expires_at
                : currentSeconds + DEFAULT_TOKEN_LIFETIME_SECONDS;
        const apiEndpoint = this.resolveApiEndpoint(data.endpoints?.api);

        const tokenInfo: CopilotTokenInfo = {
            token: data.token,
            apiEndpoint,
            expiresAt,
        };

        const ttl = Math.max(MIN_REDIS_TTL_SECONDS, expiresAt - currentSeconds - REDIS_TTL_BUFFER_SECONDS);
        await this.redis.set(cacheKey, JSON.stringify(tokenInfo), 'EX', ttl);

        return tokenInfo;
    }

    async invalidateToken(workspaceId: string): Promise<void> {
        await this.redis.del(this.tokenCacheKey(workspaceId));
    }

    private tokenCacheKey(workspaceId: string): string {
        return `copilot:token:${workspaceId}`;
    }

    private parseCachedToken(raw: string): CopilotTokenInfo | null {
        try {
            const parsed = JSON.parse(raw) as Partial<CopilotTokenInfo>;
            if (
                parsed &&
                typeof parsed.token === 'string' &&
                parsed.token.length > 0 &&
                typeof parsed.apiEndpoint === 'string' &&
                parsed.apiEndpoint.length > 0 &&
                typeof parsed.expiresAt === 'number' &&
                Number.isFinite(parsed.expiresAt)
            ) {
                return {
                    token: parsed.token,
                    apiEndpoint: this.resolveApiEndpoint(parsed.apiEndpoint),
                    expiresAt: parsed.expiresAt,
                };
            }
            return null;
        } catch {
            return null;
        }
    }

    private resolveApiEndpoint(rawEndpoint?: unknown): string {
        if (typeof rawEndpoint !== 'string' || rawEndpoint.trim() === '') {
            return DEFAULT_COPILOT_API_ENDPOINT;
        }

        try {
            const parsed = new URL(rawEndpoint.trim());
            const hostname = parsed.hostname.toLowerCase();
            const isValidHost =
                hostname === 'api.githubcopilot.com' || hostname.endsWith('.githubcopilot.com');
            if (
                parsed.protocol === 'https:' &&
                !parsed.username &&
                !parsed.password &&
                !parsed.port &&
                isValidHost
            ) {
                return parsed.origin;
            }
        } catch {
            // URL inválida: usa endpoint padrão seguro
        }

        return DEFAULT_COPILOT_API_ENDPOINT;
    }
}
