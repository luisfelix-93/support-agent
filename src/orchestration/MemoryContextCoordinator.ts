import crypto from "crypto";
import { ChatContext } from "../domain/ChatContext.js";
import { Message } from "../domain/Message.js";
import type { Memory } from "../domain/Memory.js";
import type { IContextAssembler } from "../domain/ports/IContextAssembler.js";
import type { IShortTermMemory } from "../domain/ports/IShortTermMemory.js";
import type { IMemoryRepository } from "../domain/ports/IMemoryRepository.js";
import type { IQueueService } from "../domain/ports/IQueueService.js";
import type { IEmbeddingProvider } from "../domain/ports/IEmbeddingProvider.js";
import type { IMemoryReranker } from "../domain/ports/IMemoryReranker.js";
import type { AgentRunResult } from "../domain/ports/IAgentHarness.js";
import { agentContextUtilization } from "../infrastructure/metrics/EvaluationMetrics.js";
import { withSpan } from "../infrastructure/tracing/TracerProvider.js";
import { logger } from "../config/logger.js";

const log = logger.child({ module: 'MemoryContextCoordinator' });

export interface PrepareContextParams {
    correlationId?: string;
    tenantId: string;
    workspaceId: string;
    userMessage: string;
    context: ChatContext;
    systemInstructions?: string;
}

export interface PreparedContextResult {
    assembledContext: ChatContext;
    memoriesInjected: number;
    contextUtilization: number;
}

export interface PersistTurnMemoryParams {
    tenantId: string;
    workspaceId: string;
    threadId: string;
    assembledContext: ChatContext;
    finalResponseText: string;
    status: AgentRunResult['status'];
}

export class MemoryContextCoordinator {
    constructor(
        private readonly contextAssembler: IContextAssembler,
        private readonly shortTermMemory?: IShortTermMemory,
        private readonly memoryRepository?: IMemoryRepository,
        private readonly queueService?: IQueueService,
        private readonly embeddingProvider?: IEmbeddingProvider,
        private readonly memoryReranker?: IMemoryReranker,
        private readonly maxContextTokens: number = Number(process.env.MAX_CONTEXT_TOKENS) || 4096
    ) {}

    async prepareContext(params: PrepareContextParams): Promise<PreparedContextResult> {
        let relevantMemories: Memory[] = [];

        if (this.memoryRepository && params.userMessage) {
            try {
                let queryVector: number[] | undefined;
                if (this.embeddingProvider) {
                    try {
                        queryVector = await this.embeddingProvider.generateEmbedding(params.userMessage);
                    } catch (embErr) {
                        log.warn({ err: embErr }, 'Falha ao gerar embedding da mensagem do usuário. Usando busca textual.');
                    }
                }

                relevantMemories = await withSpan(
                    'agent.long_term_memory.search',
                    {
                        attributes: {
                            'app.tenant_id': params.tenantId,
                            'app.workspace_id': params.workspaceId,
                            'agent.has_vector': !!queryVector,
                            ...(params.correlationId ? { 'app.correlation_id': params.correlationId } : {}),
                        },
                    },
                    async () => {
                        if (typeof this.memoryRepository!.searchHybrid === 'function') {
                            const hybridResults = await this.memoryRepository!.searchHybrid({
                                tenantId: params.tenantId,
                                workspaceId: params.workspaceId,
                                query: params.userMessage,
                                vector: queryVector,
                                limit: 5,
                            });

                            if (this.memoryReranker) {
                                const reranked = await this.memoryReranker.rerank(hybridResults, params.userMessage);
                                return reranked.map(r => r.memory);
                            }
                            return hybridResults.map(r => r.memory);
                        }

                        return this.memoryRepository!.searchRelevant({
                            tenantId: params.tenantId,
                            workspaceId: params.workspaceId,
                            query: params.userMessage,
                            vector: queryVector,
                            limit: 5,
                        });
                    }
                );
            } catch (memError) {
                log.warn({ err: memError }, 'Falha ao buscar memórias de longo prazo. Continuando sem memórias.');
            }
        }

        const assembledContext = await withSpan(
            'agent.context_assembly',
            {
                attributes: {
                    'agent.max_context_tokens': this.maxContextTokens,
                    'agent.memories_count': relevantMemories.length,
                    ...(params.correlationId ? { 'app.correlation_id': params.correlationId } : {}),
                },
            },
            async () => {
                return this.contextAssembler.assemble(params.context, {
                    maxTokens: this.maxContextTokens,
                    memories: relevantMemories,
                    systemInstructions: params.systemInstructions,
                });
            }
        );

        const usedTokens = assembledContext.estimatedTokens ?? (
            assembledContext.messages.reduce((acc, m) => acc + Math.ceil(m.content.length / 4), 0)
        );
        const contextUtilization = this.maxContextTokens > 0
            ? Math.min(1, Math.round((usedTokens / this.maxContextTokens) * 100) / 100)
            : 0;

        agentContextUtilization.observe({ tenantId: params.tenantId }, contextUtilization);

        return {
            assembledContext,
            memoriesInjected: relevantMemories.length,
            contextUtilization,
        };
    }

    async persistTurnMemory(params: PersistTurnMemoryParams): Promise<void> {
        if (!params.finalResponseText) {
            return;
        }

        const updatedContext = new ChatContext(
            params.assembledContext.threadID,
            params.assembledContext.workspaceId,
            [...params.assembledContext.messages],
            params.assembledContext.estimatedTokens
        );
        updatedContext.addMessage(
            new Message(crypto.randomUUID(), 'assistant', params.finalResponseText)
        );

        if (this.shortTermMemory) {
            await withSpan(
                'agent.short_term_memory.save',
                async () => {
                    await this.shortTermMemory!.set(
                        params.workspaceId,
                        params.threadId,
                        updatedContext.messages
                    );
                }
            );
        }

        if (this.queueService && params.status === 'completed') {
            const messagesPayload = updatedContext.messages.map(m => ({
                role: m.role,
                content: m.content,
            }));

            this.queueService.dispatchMemoryPromotion(
                params.tenantId,
                params.workspaceId,
                params.threadId,
                messagesPayload
            ).catch(err => {
                log.error({ err }, 'Erro ao enfileirar job de promoção de memória.');
            });
        }
    }
}
