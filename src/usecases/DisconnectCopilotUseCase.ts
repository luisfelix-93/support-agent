import type { LLMConfig, LLMProviderType } from '../domain/LLMConfig.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import type { CopilotModelCatalogService } from '../infrastructure/llm/CopilotModelCatalogService.js';
import type { GitHubDeviceAuthService } from '../infrastructure/llm/GitHubDeviceAuthService.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from './GetWorkspaceLlmConfigUseCase.js';

export class CopilotDisconnectConflictError extends Error {
    constructor(
        message = 'Cannot disconnect GitHub Copilot because it is the active provider and no fallback LLM configuration is available.'
    ) {
        super(message);
        this.name = 'CopilotDisconnectConflictError';
    }
}

export interface DisconnectCopilotResult {
    status: 'disconnected';
    workspaceId: string;
    fallbackApplied: boolean;
    activeLlm?: {
        provider: LLMProviderType;
        model?: string;
    };
}

function toActiveLlmSummary(config: LLMConfig): { provider: LLMProviderType; model?: string } {
    return {
        provider: config.provider,
        ...(config.model ? { model: config.model } : {}),
    };
}

export class DisconnectCopilotUseCase {
    constructor(
        private readonly tenantRepository: ITenantRepository,
        private readonly deviceAuthService: Pick<GitHubDeviceAuthService, 'disconnect'>,
        private readonly catalogService: Pick<CopilotModelCatalogService, 'invalidateCache'>
    ) {}

    async execute(workspaceId: string): Promise<DisconnectCopilotResult> {
        if (typeof workspaceId !== 'string' || workspaceId.trim().length === 0) {
            throw new InvalidWorkspaceLlmConfigError('workspaceId is required.');
        }

        const normalizedWorkspaceId = workspaceId.trim();
        const tenant = await this.tenantRepository.findByWorkspaceId(normalizedWorkspaceId);

        if (tenant?.llmConfig.provider === 'github-copilot') {
            const fallback = tenant.fallbackLlmConfig;
            if (!fallback || fallback.provider === 'github-copilot') {
                throw new CopilotDisconnectConflictError();
            }

            const updated = await this.tenantRepository.updateLlmConfig(
                normalizedWorkspaceId,
                fallback,
                null
            );
            if (!updated) {
                throw new WorkspaceNotFoundError(`Workspace "${normalizedWorkspaceId}" not found.`);
            }

            await this.deviceAuthService.disconnect(normalizedWorkspaceId);
            await this.catalogService.invalidateCache(normalizedWorkspaceId);

            return {
                status: 'disconnected',
                workspaceId: normalizedWorkspaceId,
                fallbackApplied: true,
                activeLlm: toActiveLlmSummary(fallback),
            };
        }

        await this.deviceAuthService.disconnect(normalizedWorkspaceId);
        await this.catalogService.invalidateCache(normalizedWorkspaceId);

        return {
            status: 'disconnected',
            workspaceId: normalizedWorkspaceId,
            fallbackApplied: false,
            ...(tenant ? { activeLlm: toActiveLlmSummary(tenant.llmConfig) } : {}),
        };
    }
}
