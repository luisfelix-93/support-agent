import type { LLMConfig, LLMProviderType } from '../domain/LLMConfig.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';

export class WorkspaceNotFoundError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WorkspaceNotFoundError';
    }
}

export class InvalidWorkspaceLlmConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InvalidWorkspaceLlmConfigError';
    }
}

export interface SafeWorkspaceLlmConfig {
    provider: LLMProviderType;
    model?: string;
    hasApiKey: boolean;
    maskedApiKey?: string;
}

export interface SafeFallbackLlmConfig {
    provider: LLMProviderType;
    model?: string;
    hasApiKey: boolean;
}

export interface WorkspaceLlmConfigView {
    workspaceId: string;
    llmConfig: SafeWorkspaceLlmConfig;
    fallbackLlmConfig: SafeFallbackLlmConfig | null;
    copilotConnected: boolean;
}

function maskApiKeyValue(trimmedKey: string): string {
    if (trimmedKey === '****' || /^\*\*\*\.\.\..{4}$/.test(trimmedKey)) {
        return trimmedKey;
    }
    return trimmedKey.length <= 4 ? '****' : `***...${trimmedKey.slice(-4)}`;
}

export function toSafeWorkspaceLlmConfigView(
    workspaceId: string,
    llmConfig: LLMConfig,
    fallbackLlmConfig: LLMConfig | undefined,
    copilotConnected: boolean
): WorkspaceLlmConfigView {
    const trimmedKey = typeof llmConfig.apiKey === 'string' ? llmConfig.apiKey.trim() : '';
    const hasApiKey = trimmedKey.length > 0;

    const safeLlmConfig: SafeWorkspaceLlmConfig = {
        provider: llmConfig.provider,
        ...(llmConfig.model ? { model: llmConfig.model } : {}),
        hasApiKey,
        ...(hasApiKey ? { maskedApiKey: maskApiKeyValue(trimmedKey) } : {}),
    };

    const safeFallback: SafeFallbackLlmConfig | null = fallbackLlmConfig
        ? {
              provider: fallbackLlmConfig.provider,
              ...(fallbackLlmConfig.model ? { model: fallbackLlmConfig.model } : {}),
              hasApiKey:
                  typeof fallbackLlmConfig.apiKey === 'string' &&
                  fallbackLlmConfig.apiKey.trim().length > 0,
          }
        : null;

    return {
        workspaceId,
        llmConfig: safeLlmConfig,
        fallbackLlmConfig: safeFallback,
        copilotConnected,
    };
}

export class GetWorkspaceLlmConfigUseCase {
    constructor(
        private readonly tenantRepository: ITenantRepository,
        private readonly copilotAuthRepository: ICopilotAuthRepository
    ) {}

    async execute(workspaceId: string): Promise<WorkspaceLlmConfigView> {
        if (typeof workspaceId !== 'string' || workspaceId.trim().length === 0) {
            throw new InvalidWorkspaceLlmConfigError('workspaceId is required.');
        }

        const normalizedWorkspaceId = workspaceId.trim();
        const tenant = this.tenantRepository.findByWorkspaceIdSafe
            ? await this.tenantRepository.findByWorkspaceIdSafe(normalizedWorkspaceId)
            : await this.tenantRepository.findByWorkspaceId(normalizedWorkspaceId);

        if (!tenant) {
            throw new WorkspaceNotFoundError(`Workspace "${normalizedWorkspaceId}" not found.`);
        }

        const copilotAuth = await this.copilotAuthRepository.findByWorkspaceId(normalizedWorkspaceId);

        return toSafeWorkspaceLlmConfigView(
            normalizedWorkspaceId,
            tenant.llmConfig,
            tenant.fallbackLlmConfig,
            Boolean(copilotAuth)
        );
    }
}
