import { isValidLLMProvider, type LLMConfig, type LLMProviderType } from '../domain/LLMConfig.js';
import type { Tenant } from '../domain/Tenant.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';
import {
    isEligibleCopilotModel,
    type CopilotModelCatalogService,
} from '../infrastructure/llm/CopilotModelCatalogService.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
    toSafeWorkspaceLlmConfigView,
    type WorkspaceLlmConfigView,
} from './GetWorkspaceLlmConfigUseCase.js';

export { InvalidWorkspaceLlmConfigError, WorkspaceNotFoundError };

export interface UpdateWorkspaceLlmConfigInput {
    workspaceId: string;
    provider: unknown;
    model: unknown;
    apiKey?: unknown;
}

interface NormalizedUpdateInput {
    workspaceId: string;
    provider: LLMProviderType;
    model: string;
    providedApiKey?: string;
}

export class UpdateWorkspaceLlmConfigUseCase {
    constructor(
        private readonly tenantRepository: ITenantRepository,
        private readonly copilotModelCatalogService: Pick<CopilotModelCatalogService, 'listModels'>,
        private readonly copilotAuthRepository: ICopilotAuthRepository
    ) {}

    async execute(input: UpdateWorkspaceLlmConfigInput): Promise<WorkspaceLlmConfigView> {
        const { workspaceId, provider, model, providedApiKey } = this.validateInput(input);

        const tenant = await this.tenantRepository.findByWorkspaceId(workspaceId);
        if (!tenant) {
            throw new WorkspaceNotFoundError(`Workspace "${workspaceId}" not found.`);
        }

        if (provider === 'github-copilot') {
            return this.applyCopilotConfig(workspaceId, model, tenant);
        }

        return this.applyByokConfig(workspaceId, provider, model, providedApiKey, tenant);
    }

    private validateInput(input: UpdateWorkspaceLlmConfigInput): NormalizedUpdateInput {
        if (typeof input?.workspaceId !== 'string' || input.workspaceId.trim().length === 0) {
            throw new InvalidWorkspaceLlmConfigError('workspaceId is required.');
        }

        if (!isValidLLMProvider(input.provider)) {
            throw new InvalidWorkspaceLlmConfigError('Invalid LLM provider.');
        }

        if (typeof input.model !== 'string' || input.model.trim().length === 0) {
            throw new InvalidWorkspaceLlmConfigError('model must be a non-empty string.');
        }

        if (input.apiKey !== undefined && typeof input.apiKey !== 'string') {
            throw new InvalidWorkspaceLlmConfigError('apiKey must be a string.');
        }

        const trimmedApiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
        if (trimmedApiKey === '****' || /^\*\*\*\.\.\./.test(trimmedApiKey)) {
            throw new InvalidWorkspaceLlmConfigError('apiKey cannot be a masked placeholder.');
        }

        return {
            workspaceId: input.workspaceId.trim(),
            provider: input.provider,
            model: input.model.trim(),
            providedApiKey: trimmedApiKey.length > 0 ? trimmedApiKey : undefined,
        };
    }

    private async applyCopilotConfig(
        workspaceId: string,
        model: string,
        tenant: Tenant
    ): Promise<WorkspaceLlmConfigView> {
        const eligibleModels = await this.copilotModelCatalogService.listModels(workspaceId);
        const isEligible = eligibleModels.some(
            (candidate) => candidate.id === model && isEligibleCopilotModel(candidate)
        );

        if (!isEligible) {
            throw new InvalidWorkspaceLlmConfigError(
                `Model "${model}" is not available or does not support chat with tool calling for GitHub Copilot.`
            );
        }

        const nextLlmConfig: LLMConfig = { provider: 'github-copilot', model };
        const shouldPreserveFallback = tenant.llmConfig.provider !== 'github-copilot';
        const nextFallbackArg = shouldPreserveFallback ? tenant.llmConfig : undefined;

        const updated = await this.tenantRepository.updateLlmConfig(
            workspaceId,
            nextLlmConfig,
            nextFallbackArg
        );
        if (!updated) {
            throw new WorkspaceNotFoundError(`Workspace "${workspaceId}" not found.`);
        }

        const effectiveFallback = shouldPreserveFallback
            ? tenant.llmConfig
            : tenant.fallbackLlmConfig;

        return toSafeWorkspaceLlmConfigView(workspaceId, nextLlmConfig, effectiveFallback, true);
    }

    private async applyByokConfig(
        workspaceId: string,
        provider: Exclude<LLMProviderType, 'github-copilot'>,
        model: string,
        providedApiKey: string | undefined,
        tenant: Tenant
    ): Promise<WorkspaceLlmConfigView> {
        const effectiveApiKey = this.resolveByokApiKey(provider, providedApiKey, tenant);
        const nextLlmConfig: LLMConfig = { provider, model, apiKey: effectiveApiKey };

        const updated = await this.tenantRepository.updateLlmConfig(workspaceId, nextLlmConfig, null);
        if (!updated) {
            throw new WorkspaceNotFoundError(`Workspace "${workspaceId}" not found.`);
        }

        const copilotAuth = await this.copilotAuthRepository.findByWorkspaceId(workspaceId);

        return toSafeWorkspaceLlmConfigView(
            workspaceId,
            nextLlmConfig,
            undefined,
            Boolean(copilotAuth)
        );
    }

    private resolveByokApiKey(
        provider: Exclude<LLMProviderType, 'github-copilot'>,
        providedApiKey: string | undefined,
        tenant: Tenant
    ): string {
        if (providedApiKey) {
            return providedApiKey;
        }

        const activeKey =
            tenant.llmConfig.provider === provider ? tenant.llmConfig.apiKey?.trim() : undefined;
        if (activeKey && activeKey.length > 0) {
            return activeKey;
        }

        const fallbackKey =
            tenant.fallbackLlmConfig?.provider === provider
                ? tenant.fallbackLlmConfig.apiKey?.trim()
                : undefined;
        if (fallbackKey && fallbackKey.length > 0) {
            return fallbackKey;
        }

        throw new InvalidWorkspaceLlmConfigError(
            `apiKey is required when configuring provider "${provider}".`
        );
    }
}
