import OpenAI from 'openai';
import { logger } from '../../config/logger.js';
import type { ILLMProvider, LLMResponse } from '../../domain/ports/ILLMProvider.js';
import type { ChatContext } from '../../domain/ChatContext.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import { buildCopilotInferenceHeaders, type CopilotInitiator } from './CopilotHeaders.js';
import { normalizeCopilotEndpoint, type ICopilotModelCatalog } from './CopilotModelCatalogService.js';
import type { CopilotEndpointType, ICopilotExecutionStrategy } from './CopilotExecutionStrategy.js';
import { CopilotChatCompletionsStrategy } from './CopilotChatCompletionsStrategy.js';
import { CopilotResponsesStrategy } from './CopilotResponsesStrategy.js';

const log = logger.child({ module: 'CopilotAdapter' });

function extractUpstreamErrorDetails(err: unknown): { status?: number; code?: string } {
    const status =
        typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : undefined;
    const rawCode = (err as any)?.code ?? (err as any)?.error?.code;
    const code = typeof rawCode === 'string' && rawCode.trim().length > 0 ? rawCode.trim() : undefined;

    return {
        ...(status !== undefined ? { status } : {}),
        ...(code !== undefined ? { code } : {}),
    };
}

function isUnsupportedChatEndpointError(err: unknown): boolean {
    const { status, code } = extractUpstreamErrorDetails(err);
    if (status !== 400) {
        return false;
    }

    return code === 'unsupported_api_for_model' || code === 'model_not_supported';
}

export class CopilotAdapter implements ILLMProvider {
    public readonly providerName = 'github-copilot';
    public readonly modelName: string;

    constructor(
        private readonly workspaceId: string,
        private readonly model: string,
        private readonly tokenService: ICopilotTokenProvider,
        private readonly modelCatalog?: ICopilotModelCatalog,
        private readonly strategies: Record<CopilotEndpointType, ICopilotExecutionStrategy> = {
            '/chat/completions': new CopilotChatCompletionsStrategy(),
            '/responses': new CopilotResponsesStrategy(),
        }
    ) {
        this.modelName = this.model;
    }

    async generateResponse(context: ChatContext, tools?: any[]): Promise<LLMResponse> {
        const { endpoint, hasExplicitEndpointMetadata } = await this.resolveEndpoint();

        try {
            return await this.executeWithAuthRetry(endpoint, context, tools);
        } catch (err) {
            if (
                endpoint === '/chat/completions' &&
                !hasExplicitEndpointMetadata &&
                isUnsupportedChatEndpointError(err)
            ) {
                log.warn(
                    { workspaceId: this.workspaceId, model: this.model, fromEndpoint: endpoint, toEndpoint: '/responses' },
                    'Modelo rejeitado em /chat/completions sem metadado de endpoint; tentando fallback para /responses.'
                );
                try {
                    return await this.executeWithAuthRetry('/responses', context, tools);
                } catch (fallbackErr) {
                    this.logUpstreamFailure('/responses', fallbackErr);
                    throw fallbackErr;
                }
            }
            this.logUpstreamFailure(endpoint, err);
            throw err;
        }
    }

    private logUpstreamFailure(endpoint: CopilotEndpointType, err: unknown): void {
        const { status, code } = extractUpstreamErrorDetails(err);
        log.error(
            {
                workspaceId: this.workspaceId,
                model: this.model,
                endpoint,
                ...(status !== undefined ? { status } : {}),
                ...(code !== undefined ? { code } : {}),
                errorMessage: err instanceof Error ? err.message : String(err),
            },
            'Erro na chamada upstream ao GitHub Copilot.'
        );
    }

    private async resolveEndpoint(): Promise<{
        endpoint: CopilotEndpointType;
        hasExplicitEndpointMetadata: boolean;
    }> {
        if (!this.modelCatalog) {
            return { endpoint: '/chat/completions', hasExplicitEndpointMetadata: false };
        }

        let modelSummary;
        try {
            modelSummary = await this.modelCatalog.getModelById(this.workspaceId, this.model);
        } catch (err) {
            log.warn(
                { workspaceId: this.workspaceId, model: this.model, err },
                'Falha ao consultar catálogo Copilot para roteamento de endpoint; usando /chat/completions.'
            );
            return { endpoint: '/chat/completions', hasExplicitEndpointMetadata: false };
        }

        if (modelSummary?.supportedEndpoints && modelSummary.supportedEndpoints.length > 0) {
            const normalized = modelSummary.supportedEndpoints.map(normalizeCopilotEndpoint);
            const supportsResponses = normalized.includes('/responses');
            const supportsChat = normalized.includes('/chat/completions');

            if (supportsResponses && !supportsChat) {
                return { endpoint: '/responses', hasExplicitEndpointMetadata: true };
            }
            if (supportsChat) {
                return { endpoint: '/chat/completions', hasExplicitEndpointMetadata: true };
            }
            if (supportsResponses) {
                return { endpoint: '/responses', hasExplicitEndpointMetadata: true };
            }
        }

        return { endpoint: '/chat/completions', hasExplicitEndpointMetadata: false };
    }

    private async executeWithAuthRetry(
        endpoint: CopilotEndpointType,
        context: ChatContext,
        tools?: any[]
    ): Promise<LLMResponse> {
        const lastMessage = context.messages[context.messages.length - 1];
        const initiator: CopilotInitiator =
            lastMessage && lastMessage.role !== 'user' ? 'agent' : 'user';

        const runOnce = async () => {
            const { token, apiEndpoint } = await this.tokenService.getCopilotToken(this.workspaceId);
            const client = new OpenAI({
                apiKey: token,
                baseURL: apiEndpoint,
                defaultHeaders: buildCopilotInferenceHeaders({ initiator }),
            });

            return this.strategies[endpoint].execute({
                client,
                model: this.model,
                context,
                tools,
            });
        };

        try {
            return await runOnce();
        } catch (err) {
            if ((err as { status?: number })?.status === 401) {
                await this.tokenService.invalidateToken(this.workspaceId);
                return await runOnce();
            }
            throw err;
        }
    }
}
