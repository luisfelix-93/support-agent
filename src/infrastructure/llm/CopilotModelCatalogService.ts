import type { Redis } from 'ioredis';
import { logger } from '../../config/logger.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import { buildCopilotModelsHeaders } from './CopilotHeaders.js';

const log = logger.child({ module: 'CopilotModelCatalogService' });

const COPILOT_MODELS_TIMEOUT_MS = 15_000;
const COPILOT_MODELS_CACHE_TTL_SECONDS = 60;
const REDIS_CACHE_TIMEOUT_MS = 500;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const SUPPORTED_COPILOT_ENDPOINTS = new Set(['/chat/completions', '/responses']);

export function normalizeCopilotEndpoint(endpoint: string): string {
    const normalized = endpoint.trim().toLowerCase();
    if (normalized.length === 0) {
        return '';
    }
    return normalized.startsWith('/') ? normalized : `/${normalized}`;
}

export type CopilotModelCacheClient = Pick<Redis, 'get' | 'set' | 'del'>;

export type CopilotModelSummary = {
    id: string;
    name: string;
    vendor?: string;
    modelPickerEnabled?: boolean;
    policyState?: string;
    supportedEndpoints?: string[];
    capabilities?: Record<string, unknown>;
};

export interface ICopilotModelCatalog {
    listModels(workspaceId: string): Promise<CopilotModelSummary[]>;
    getModelById(workspaceId: string, modelId: string): Promise<CopilotModelSummary | null>;
    invalidateCache(workspaceId: string): Promise<void>;
}

export class CopilotUpstreamError extends Error {
    constructor(
        message: string,
        public readonly status = 502
    ) {
        super(message);
        this.name = 'CopilotUpstreamError';
    }
}

interface RawCopilotModel {
    id?: unknown;
    name?: unknown;
    vendor?: unknown;
    model_picker_enabled?: unknown;
    modelPickerEnabled?: unknown;
    policy?: unknown;
    policyState?: unknown;
    supported_endpoints?: unknown;
    supportedEndpoints?: unknown;
    capabilities?: unknown;
}

interface RawCopilotModelsResponse {
    data?: unknown;
    models?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeRecord(record: Record<string, unknown>): Record<string, unknown> {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(record)) {
        if (FORBIDDEN_RECORD_KEYS.has(key)) {
            continue;
        }
        clean[key] = isRecord(value) ? sanitizeRecord(value) : value;
    }
    return clean;
}

function normalizeModelSummary(item: RawCopilotModel): CopilotModelSummary {
    const id = (item.id as string).trim();
    const name = typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : id;

    const summary: CopilotModelSummary = { id, name };
    if (typeof item.vendor === 'string' && item.vendor.trim().length > 0) {
        summary.vendor = item.vendor.trim();
    }

    const pickerEnabled = item.model_picker_enabled ?? item.modelPickerEnabled;
    if (typeof pickerEnabled === 'boolean') {
        summary.modelPickerEnabled = pickerEnabled;
    }

    const rawPolicyState =
        isRecord(item.policy) && typeof item.policy.state === 'string'
            ? item.policy.state
            : typeof item.policyState === 'string'
              ? item.policyState
              : undefined;
    if (rawPolicyState !== undefined) {
        const normalizedPolicyState = rawPolicyState.trim().toLowerCase();
        if (normalizedPolicyState.length > 0) {
            summary.policyState = normalizedPolicyState;
        }
    }

    const rawSupportedEndpoints = Array.isArray(item.supported_endpoints)
        ? item.supported_endpoints
        : Array.isArray(item.supportedEndpoints)
          ? item.supportedEndpoints
          : undefined;
    if (rawSupportedEndpoints !== undefined) {
        const seen = new Set<string>();
        const normalizedEndpoints: string[] = [];
        for (const entry of rawSupportedEndpoints) {
            if (typeof entry !== 'string') {
                continue;
            }
            const normalizedEndpoint = normalizeCopilotEndpoint(entry);
            if (normalizedEndpoint.length === 0 || seen.has(normalizedEndpoint)) {
                continue;
            }
            seen.add(normalizedEndpoint);
            normalizedEndpoints.push(normalizedEndpoint);
        }
        summary.supportedEndpoints = normalizedEndpoints;
    }

    if (isRecord(item.capabilities)) {
        summary.capabilities = sanitizeRecord(item.capabilities);
    }

    return summary;
}

function isValidCachedModelSummary(value: unknown): value is RawCopilotModel {
    if (!isRecord(value)) {
        return false;
    }

    return (
        typeof value.id === 'string' &&
        value.id.trim().length > 0 &&
        typeof value.name === 'string' &&
        value.name.trim().length > 0
    );
}

export function isEligibleCopilotModel(model: CopilotModelSummary): boolean {
    if (!isRecord(model) || model.modelPickerEnabled !== true) {
        return false;
    }

    if (!Object.hasOwn(model, 'capabilities')) {
        return false;
    }

    const capabilities = model.capabilities;
    if (!isRecord(capabilities) || !Object.hasOwn(capabilities, 'type') || capabilities.type !== 'chat') {
        return false;
    }

    if (!Object.hasOwn(capabilities, 'supports') || !isRecord(capabilities.supports)) {
        return false;
    }

    if (!Object.hasOwn(capabilities.supports, 'tool_calls') || capabilities.supports.tool_calls !== true) {
        return false;
    }

    if (model.policyState !== undefined) {
        if (typeof model.policyState !== 'string' || model.policyState.trim().toLowerCase() !== 'enabled') {
            return false;
        }
    }

    if (model.supportedEndpoints !== undefined) {
        if (!Array.isArray(model.supportedEndpoints)) {
            return false;
        }
        const hasSupportedEndpoint = model.supportedEndpoints.some(
            (endpoint) =>
                typeof endpoint === 'string' &&
                SUPPORTED_COPILOT_ENDPOINTS.has(normalizeCopilotEndpoint(endpoint))
        );
        if (!hasSupportedEndpoint) {
            return false;
        }
    }

    return true;
}

async function withCacheTimeout<T>(operation: Promise<T>, timeoutMs: number = REDIS_CACHE_TIMEOUT_MS): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`Redis cache operation timed out after ${timeoutMs}ms.`));
                }, timeoutMs);
                timer.unref?.();
            }),
        ]);
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

export class CopilotModelCatalogService implements ICopilotModelCatalog {
    constructor(
        private readonly tokenService: ICopilotTokenProvider,
        private readonly redis?: CopilotModelCacheClient,
        private readonly cacheTtlSeconds: number = COPILOT_MODELS_CACHE_TTL_SECONDS
    ) {
        if (!Number.isInteger(cacheTtlSeconds) || cacheTtlSeconds <= 0) {
            throw new Error('cacheTtlSeconds must be a positive integer.');
        }
    }

    async invalidateCache(workspaceId: string): Promise<void> {
        if (!this.redis) {
            return;
        }

        try {
            await withCacheTimeout(this.redis.del(this.modelsCacheKey(workspaceId)));
        } catch (err) {
            log.warn({ err, workspaceId }, 'Falha ao invalidar cache de modelos Copilot no Redis.');
        }
    }

    async listModels(workspaceId: string): Promise<CopilotModelSummary[]> {
        const { token, apiEndpoint } = await this.tokenService.getCopilotToken(workspaceId);

        const cached = await this.readCachedModels(workspaceId);
        if (cached) {
            return cached;
        }

        const eligibleModels = await this.fetchAndNormalizeModels(token, apiEndpoint);
        await this.writeCachedModels(workspaceId, eligibleModels);

        return eligibleModels;
    }

    async getModelById(workspaceId: string, modelId: string): Promise<CopilotModelSummary | null> {
        if (typeof modelId !== 'string' || modelId.trim().length === 0) {
            return null;
        }

        const models = await this.listModels(workspaceId);
        const normalizedId = modelId.trim();
        return models.find((model) => model.id === normalizedId) ?? null;
    }

    private async readCachedModels(workspaceId: string): Promise<CopilotModelSummary[] | null> {
        if (!this.redis) {
            return null;
        }

        try {
            const cachedRaw = await withCacheTimeout(this.redis.get(this.modelsCacheKey(workspaceId)));
            if (cachedRaw === null) {
                return null;
            }

            const parsed: unknown = JSON.parse(cachedRaw);
            if (!Array.isArray(parsed) || !parsed.every(isValidCachedModelSummary)) {
                log.warn({ workspaceId }, 'Cache de modelos Copilot inválido no Redis; ignorando.');
                return null;
            }

            return parsed.map(normalizeModelSummary).filter(isEligibleCopilotModel);
        } catch (err) {
            log.warn({ err, workspaceId }, 'Falha ao ler cache de modelos Copilot no Redis; consultando upstream.');
            return null;
        }
    }

    private async writeCachedModels(workspaceId: string, models: CopilotModelSummary[]): Promise<void> {
        if (!this.redis) {
            return;
        }

        try {
            await withCacheTimeout(
                this.redis.set(
                    this.modelsCacheKey(workspaceId),
                    JSON.stringify(models),
                    'EX',
                    this.cacheTtlSeconds
                )
            );
        } catch (err) {
            log.warn({ err, workspaceId }, 'Falha ao gravar cache de modelos Copilot no Redis.');
        }
    }

    private resolveModelsUrl(apiEndpoint: string): string {
        let parsed: URL;
        try {
            parsed = new URL(apiEndpoint.trim());
        } catch {
            throw new CopilotUpstreamError('Invalid GitHub Copilot API endpoint URL.');
        }

        const hostname = parsed.hostname.toLowerCase();
        const isAllowedHost = hostname === 'api.githubcopilot.com' || hostname.endsWith('.githubcopilot.com');
        if (
            parsed.protocol !== 'https:' ||
            parsed.username !== '' ||
            parsed.password !== '' ||
            parsed.port !== '' ||
            !isAllowedHost
        ) {
            throw new CopilotUpstreamError('Untrusted GitHub Copilot API endpoint.');
        }

        return `${parsed.origin}/models`;
    }

    private async fetchAndNormalizeModels(token: string, apiEndpoint: string): Promise<CopilotModelSummary[]> {
        const url = this.resolveModelsUrl(apiEndpoint);

        const response = await fetch(url, {
            method: 'GET',
            headers: buildCopilotModelsHeaders(token),
            redirect: 'error',
            signal: AbortSignal.timeout(COPILOT_MODELS_TIMEOUT_MS),
        });

        if (!response.ok) {
            throw new CopilotUpstreamError(
                `GitHub Copilot models request failed with HTTP ${response.status}.`,
                response.status
            );
        }

        let payload: RawCopilotModelsResponse;
        try {
            payload = (await response.json()) as RawCopilotModelsResponse;
        } catch {
            throw new CopilotUpstreamError('GitHub Copilot models endpoint returned invalid JSON response.');
        }

        const rawList = Array.isArray(payload?.data)
            ? payload.data
            : Array.isArray(payload?.models)
              ? payload.models
              : [];

        return rawList
            .filter((item): item is RawCopilotModel => isRecord(item))
            .filter((item) => typeof item.id === 'string' && item.id.trim().length > 0)
            .map(normalizeModelSummary)
            .filter(isEligibleCopilotModel);
    }

    private modelsCacheKey(workspaceId: string): string {
        const normalized = workspaceId.trim();
        if (!normalized || /[:*\s]/.test(normalized)) {
            throw new Error('Invalid workspaceId for Copilot models cache key.');
        }
        return `copilot:models:${normalized}`;
    }
}
