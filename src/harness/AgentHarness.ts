import crypto from "crypto";
import type { IAgentHarness, AgentRunInput, AgentRunResult } from "../domain/ports/IAgentHarness.js";
import type { IShortTermMemory } from "../domain/ports/IShortTermMemory.js";
import type { IContextAssembler } from "../domain/ports/IContextAssembler.js";
import type { IMemoryRepository } from "../domain/ports/IMemoryRepository.js";
import type { IQueueService } from "../domain/ports/IQueueService.js";
import type { IEmbeddingProvider } from "../domain/ports/IEmbeddingProvider.js";
import type { IAgentRunRepository } from "../domain/ports/IAgentRunRepository.js";
import type { IMemoryReranker } from "../domain/ports/IMemoryReranker.js";
import type { Memory } from "../domain/Memory.js";
import { AgentRun, type ToolCallRecord } from "../domain/AgentRun.js";
import type { LLMCallRecord } from "../domain/LLMCallRecord.js";
import { calculateCost } from "../domain/pricing/LLMPricingTable.js";
import { Message } from "../domain/Message.js";
import { ExecutionPolicy } from "./ExecutionPolicy.js";
import { ToolOutputSanitizer } from "./ToolOutputSanitizer.js";
import { logger } from "../config/logger.js";
import {
    agentRunsTotal,
    agentRunsFailedTotal,
    agentRunDurationSeconds,
    agentToolCallsTotal
} from "../infrastructure/metrics/AgentMetrics.js";
import {
    agentLlmTokensTotal,
    agentRunCostUsd,
    agentContextUtilization
} from "../infrastructure/metrics/EvaluationMetrics.js";
import { withSpan } from "../infrastructure/tracing/TracerProvider.js";
import { CircuitBreakerOpenError } from "../infrastructure/resilience/CircuitBreaker.js";

const baseLog = logger.child({ module: 'AgentHarness' });

function sortKeysRecursively(obj: unknown): unknown {
    if (obj === null || typeof obj !== 'object') {
        return obj;
    }
    if (Array.isArray(obj)) {
        return obj.map(sortKeysRecursively);
    }
    const record = obj as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) {
        result[key] = sortKeysRecursively(record[key]);
    }
    return result;
}

export function getToolCallSignature(toolCall: { name: string; parameters?: Record<string, unknown> }): string {
    const name = toolCall.name || '';
    const params = toolCall.parameters ?? {};
    try {
        const sortedParams = sortKeysRecursively(params);
        return `${name}:${JSON.stringify(sortedParams)}`;
    } catch {
        return `${name}:${JSON.stringify(params)}`;
    }
}

export function getToolTargetKey(toolCall: { name: string; parameters?: Record<string, unknown> }): string {
    const name = toolCall.name || '';
    const params = toolCall.parameters ?? {};

    // 1. Chaves de recursos específicos conhecidos (alvo primário)
    const targetKeys = [
        'table_name', 'table',
        'query',
        'collection_name', 'collection',
        'pod_name', 'pod',
        'deployment_name', 'deployment',
        'service_name', 'service',
        'namespace',
        'url', 'endpoint', 'path',
        'id'
    ];

    for (const key of targetKeys) {
        if (params[key] !== undefined && params[key] !== null && String(params[key]).trim() !== '') {
            const normalizedVal = String(params[key]).trim().toLowerCase().replace(/\s+/g, ' ');
            return `${name}:${key}=${normalizedVal}`;
        }
    }

    // 2. Se não houver chave de recurso explícita, normaliza excluindo parâmetros puramente cosméticos/secundários
    const ignoredCosmeticKeys = new Set([
        'output_format',
        'format',
        'max_rows',
        'limit',
        'step',
        'since_minutes',
        'timeout',
        'pretty',
        'verbose',
        'schema_name'
    ]);

    const filteredParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
        if (!ignoredCosmeticKeys.has(k)) {
            filteredParams[k] = v;
        }
    }

    if (Object.keys(filteredParams).length > 0) {
        try {
            const sorted = sortKeysRecursively(filteredParams);
            return `${name}:${JSON.stringify(sorted)}`;
        } catch {
            return `${name}:${JSON.stringify(filteredParams)}`;
        }
    }

    // 3. Ferramentas sem parâmetros ou apenas com parâmetros cosméticos (ex.: list_my_integrations)
    return name;
}

export class AgentHarness implements IAgentHarness {
    constructor(
        private readonly contextAssembler: IContextAssembler,
        private readonly shortTermMemory?: IShortTermMemory,
        private readonly executionPolicy: ExecutionPolicy = new ExecutionPolicy(),
        private readonly memoryRepository?: IMemoryRepository,
        private readonly queueService?: IQueueService,
        private readonly embeddingProvider?: IEmbeddingProvider,
        private readonly agentRunRepository?: IAgentRunRepository,
        private readonly memoryReranker?: IMemoryReranker,
        private readonly toolOutputSanitizer: ToolOutputSanitizer = new ToolOutputSanitizer()
    ) {}

    async run(input: AgentRunInput): Promise<AgentRunResult> {
        return withSpan(
            'agent.execute',
            {
                attributes: {
                    'app.tenant_id': input.tenantId,
                    'app.workspace_id': input.workspaceId,
                    'app.thread_id': input.threadId,
                },
            },
            async (rootSpan) => {
                const runId = crypto.randomUUID();
                rootSpan.setAttribute('agent.run_id', runId);
                if (input.sessionId) {
                    rootSpan.setAttribute('agent.session_id', input.sessionId);
                }
                const startTime = Date.now();
                const log = baseLog.child({ runId, tenantId: input.tenantId, threadId: input.threadId, sessionId: input.sessionId });

                log.info('Iniciando execução do Agent Harness.');

                const resolvedSystemInstructions = input.agent?.systemInstructions ?? input.systemInstructions;
                const resolvedTools = (input.agent?.tools ?? input.tools) as any[] | undefined;
                const resolvedMetadata = input.agent?.metadata ?? input.metadata;

                const run = new AgentRun(
                    runId,
                    input.tenantId,
                    input.workspaceId,
                    input.threadId,
                    'running',
                    0,
                    [],
                    new Date(),
                    undefined,
                    undefined,
                    input.sessionId
                );
                run.userMessage = input.userMessage;
                const rawPlaybookIds = resolvedMetadata?.playbookIds;
                if (Array.isArray(rawPlaybookIds) && rawPlaybookIds.length > 0) {
                    run.playbookIds = rawPlaybookIds.filter((id): id is string => typeof id === 'string');
                }

                let finalResponseText = '';
                let status: 'completed' | 'failed' | 'max_iterations' | 'cancelled' | 'timeout' = 'completed';

                let timeoutTriggered = false;
                let cancelledTriggered = Boolean(input.signal?.aborted);
                let gracefulDrainExecuted = false;
                const abortController = new AbortController();
                if (cancelledTriggered) {
                    abortController.abort();
                }

                const onExternalAbort = () => {
                    cancelledTriggered = true;
                    abortController.abort();
                    log.warn('Execução do AgentHarness cancelada via AbortSignal.');
                };
                input.signal?.addEventListener('abort', onExternalAbort, { once: true });

                const globalTimeoutTimer = setTimeout(() => {
                    timeoutTriggered = true;
                    abortController.abort();
                    log.warn({ maxRunTimeMs: this.executionPolicy.maxRunTimeMs }, 'Timeout global atingido no AgentHarness.');
                }, this.executionPolicy.maxRunTimeMs);

                const generateLlmWithTimeout = async (ctx: any, tools?: any[], customTimeoutMs?: number) => {
                    if (cancelledTriggered || input.signal?.aborted) {
                        cancelledTriggered = true;
                        throw new Error('Execução cancelada via AbortSignal.');
                    }
                    let timer: NodeJS.Timeout | undefined;
                    let abortListener: (() => void) | undefined;
                    const timeoutMs = customTimeoutMs !== undefined ? customTimeoutMs : this.executionPolicy.llmTimeoutMs;
                    const timeoutPromise = new Promise<never>((_, reject) => {
                        timer = setTimeout(() => {
                            reject(new Error(`Timeout de ${timeoutMs}ms no LLM`));
                        }, timeoutMs);
                    });
                    const abortPromise = new Promise<never>((_, reject) => {
                        abortListener = () => reject(new Error('Execução cancelada via AbortSignal.'));
                        input.signal?.addEventListener('abort', abortListener, { once: true });
                    });

                    const callStartTime = Date.now();
                    try {
                        const races: Promise<any>[] = [
                            input.llmProvider.generateResponse(ctx, tools),
                            timeoutPromise,
                        ];
                        if (input.signal) {
                            races.push(abortPromise);
                        }
                        const response = await Promise.race(races);
                        const latencyMs = Date.now() - callStartTime;

                        const provider = input.llmProvider.providerName || 'unknown';
                        const model = input.llmProvider.modelName || 'unknown';
                        const inputTokens = response.usage?.inputTokens ?? 0;
                        const outputTokens = response.usage?.outputTokens ?? 0;
                        const totalTokens = response.usage?.totalTokens ?? (inputTokens + outputTokens);
                        const costUsd = calculateCost(model, inputTokens, outputTokens);

                        const callRecord: LLMCallRecord = {
                            provider,
                            model,
                            inputTokens,
                            outputTokens,
                            totalTokens,
                            latencyMs,
                            resultType: response.type,
                            costUsd,
                        };
                        run.recordLLMCall(callRecord);

                        if (inputTokens > 0) {
                            agentLlmTokensTotal.inc({ tenantId: input.tenantId, provider, model, direction: 'input' }, inputTokens);
                        }
                        if (outputTokens > 0) {
                            agentLlmTokensTotal.inc({ tenantId: input.tenantId, provider, model, direction: 'output' }, outputTokens);
                        }
                        if (costUsd > 0) {
                            agentRunCostUsd.inc({ tenantId: input.tenantId, provider, model }, costUsd);
                        }

                        return response;
                    } finally {
                        if (timer) clearTimeout(timer);
                        if (abortListener && input.signal) {
                            input.signal.removeEventListener('abort', abortListener);
                        }
                    }
                };

                const isCircuitBreakerOpen = (client: any): boolean => {
                    try {
                        if (typeof client.getCircuitBreaker === 'function') {
                            return client.getCircuitBreaker()?.isOpen() ?? false;
                        }
                    } catch {
                        return false;
                    }
                    return false;
                };

                try {
                    if (cancelledTriggered) {
                        const durationMs = Date.now() - startTime;
                        status = 'cancelled';
                        finalResponseText = 'Execução cancelada pelo chamador.';
                        run.finalResponse = finalResponseText;
                        run.finish('cancelled');
                        rootSpan.setAttribute('agent.status', 'cancelled');

                        if (this.agentRunRepository) {
                            await this.agentRunRepository.save(run).catch(err => {
                                log.error({ err, runId }, 'Erro ao persistir AgentRun cancelado.');
                            });
                        }

                        agentRunsTotal.inc({ tenantId: input.tenantId, status: 'cancelled' });
                        agentRunDurationSeconds.observe({ tenantId: input.tenantId, status: 'cancelled' }, durationMs / 1000);

                        return {
                            runId,
                            response: finalResponseText,
                            iterations: run.iterations,
                            toolCalls: run.toolCalls,
                            status: 'cancelled',
                            durationMs,
                            metadata: resolvedMetadata,
                            tokens: {
                                inputTokens: run.totalInputTokens,
                                outputTokens: run.totalOutputTokens,
                                totalTokens: run.totalTokens,
                                costUsd: run.costUsd,
                            },
                        };
                    }

                    // 1. Recuperação de Memórias de Longo Prazo e Semântica (Fase 4 & 6)
                    let relevantMemories: Memory[] = [];
                    if (this.memoryRepository && input.userMessage) {
                        try {
                            let queryVector: number[] | undefined;
                            if (this.embeddingProvider) {
                                try {
                                    queryVector = await this.embeddingProvider.generateEmbedding(input.userMessage);
                                } catch (embErr) {
                                    log.warn({ err: embErr }, 'Falha ao gerar embedding da mensagem do usuário. Usando busca textual.');
                                }
                            }

                            relevantMemories = await withSpan(
                                'agent.long_term_memory.search',
                                {
                                    attributes: {
                                        'app.tenant_id': input.tenantId,
                                        'app.workspace_id': input.workspaceId,
                                        'agent.has_vector': !!queryVector,
                                    },
                                },
                                async () => {
                                    if (typeof this.memoryRepository!.searchHybrid === 'function') {
                                        const hybridResults = await this.memoryRepository!.searchHybrid({
                                            tenantId: input.tenantId,
                                            workspaceId: input.workspaceId,
                                            query: input.userMessage!,
                                            vector: queryVector,
                                            limit: 5,
                                        });

                                        if (this.memoryReranker) {
                                            const reranked = await this.memoryReranker.rerank(hybridResults, input.userMessage!);
                                            return reranked.map(r => r.memory);
                                        }
                                        return hybridResults.map(r => r.memory);
                                    }

                                    return this.memoryRepository!.searchRelevant({
                                        tenantId: input.tenantId,
                                        workspaceId: input.workspaceId,
                                        query: input.userMessage,
                                        vector: queryVector,
                                        limit: 5,
                                    });
                                }
                            );
                        } catch (memError) {
                            log.warn({ err: memError }, 'Falha ao buscar memórias de longo prazo. Continuando sem memórias.');
                        }
                    }

                    // 2. Context Assembly com Token Budgeting e Memórias Injetadas
                    const assembledContext = await withSpan(
                        'agent.context_assembly',
                        {
                            attributes: {
                                'agent.max_context_tokens': this.executionPolicy.maxContextTokens,
                                'agent.memories_count': relevantMemories.length,
                            },
                        },
                        async () => {
                            return this.contextAssembler.assemble(input.context, {
                                maxTokens: this.executionPolicy.maxContextTokens,
                                memories: relevantMemories,
                                systemInstructions: resolvedSystemInstructions,
                            });
                        }
                    );

                    run.memoriesInjected = relevantMemories.length;
                    const budget = this.executionPolicy.maxContextTokens;
                    const usedTokens = assembledContext.estimatedTokens ?? (assembledContext.messages.reduce((acc, m) => acc + Math.ceil(m.content.length / 4), 0));
                    const utilization = budget > 0 ? Math.min(1, Math.round((usedTokens / budget) * 100) / 100) : 0;
                    run.contextUtilization = utilization;
                    agentContextUtilization.observe({ tenantId: input.tenantId }, utilization);

                    // Fallback imediato se o Circuit Breaker do MCP já estiver aberto antes da chamada
                    const cbInitiallyOpen = isCircuitBreakerOpen(input.mcpClient);
                    const initialTools = cbInitiallyOpen ? [] : resolvedTools;

                    if (cbInitiallyOpen) {
                        log.warn('Circuit Breaker do MCP está aberto. Ignorando ferramentas e respondendo com LLM puro.');
                        assembledContext.addMessage(
                            new Message(
                                crypto.randomUUID(),
                                'system',
                                'Aviso do Sistema: O serviço de ferramentas externas está temporariamente indisponível (circuito aberto). Por favor, responda com o seu conhecimento prévio informando que ações externas estão indisponíveis.'
                            )
                        );
                    }

                    // 3. Loop iterativo LLM ↔ MCP
                    let currentDecision = await withSpan(
                        'agent.llm_call',
                        {
                            attributes: {
                                'agent.iteration': 0,
                            },
                        },
                        async () => generateLlmWithTimeout(assembledContext, initialTools)
                    );
                    let iteration = 0;
                    let lastToolSignature: string | undefined;
                    let consecutiveIdenticalCalls = 0;
                    let lastToolTargetKey: string | undefined;
                    let consecutiveTargetCalls = 0;

                    while (
                        currentDecision.type === 'tool_call' &&
                        this.executionPolicy.shouldContinue(iteration) &&
                        !timeoutTriggered &&
                        !cancelledTriggered
                    ) {
                        const elapsedMs = Date.now() - startTime;
                        const remainingMs = this.executionPolicy.maxRunTimeMs - elapsedMs;

                        if (remainingMs <= this.executionPolicy.timeoutDrainMarginMs) {
                            log.warn(
                                {
                                    elapsedMs,
                                    remainingMs,
                                    timeoutDrainMarginMs: this.executionPolicy.timeoutDrainMarginMs,
                                    iteration
                                },
                                'Tempo limite de execução próximo do fim (Graceful Drain ativado). Interrompendo chamadas de ferramentas para síntese.'
                            );
                            rootSpan.setAttribute('agent.graceful_drain', true);

                            assembledContext.addMessage(
                                new Message(
                                    crypto.randomUUID(),
                                    'system',
                                    'Aviso do Sistema: O tempo limite de execução está próximo do fim. Não utilize mais ferramentas. Resuma imediatamente as evidências, logs e métricas coletados até agora e apresente suas conclusões e recomendações ao operador.'
                                )
                            );

                            const drainTimeoutMs = Math.max(1000, remainingMs - 1000);
                            try {
                                const fallbackDecision = await withSpan(
                                    'agent.llm_call:graceful_drain',
                                    async () => generateLlmWithTimeout(assembledContext, [], drainTimeoutMs)
                                );

                                finalResponseText = fallbackDecision.type === 'text'
                                    ? fallbackDecision.content
                                    : 'Tempo limite de execução próximo do fim. Síntese das evidências coletadas até o momento.';
                            } catch (drainErr) {
                                log.warn({ err: drainErr }, 'Falha na chamada de síntese do graceful drain. Usando fallback textual.');
                                finalResponseText = 'A análise foi concluída preventivamente antes do tempo limite. As evidências parciais foram registradas.';
                            }

                            gracefulDrainExecuted = true;
                            status = 'completed';
                            break;
                        }

                        const toolCall = currentDecision.tool;
                        const signature = getToolCallSignature(toolCall);
                        const targetKey = getToolTargetKey(toolCall);

                        let isStagnated = false;

                        if (signature === lastToolSignature) {
                            consecutiveIdenticalCalls++;
                        } else {
                            lastToolSignature = signature;
                            consecutiveIdenticalCalls = 1;
                        }

                        if (targetKey === lastToolTargetKey) {
                            consecutiveTargetCalls++;
                        } else {
                            lastToolTargetKey = targetKey;
                            consecutiveTargetCalls = 1;
                        }

                        if (
                            consecutiveIdenticalCalls >= this.executionPolicy.maxIdenticalToolCalls ||
                            consecutiveTargetCalls >= this.executionPolicy.maxIdenticalToolCalls
                        ) {
                            isStagnated = true;
                        }

                        if (isStagnated) {
                            log.warn(
                                {
                                    tool: toolCall.name,
                                    targetKey,
                                    consecutiveIdenticalCalls,
                                    consecutiveTargetCalls,
                                    maxIdenticalToolCalls: this.executionPolicy.maxIdenticalToolCalls
                                },
                                'Loop/estagnação detectado: ferramenta chamada consecutivamente com parâmetros idênticos ou mesmo alvo semântico. Interrompendo execução para síntese.'
                            );
                            rootSpan.setAttribute('agent.loop_detected', true);

                            assembledContext.addMessage(
                                new Message(
                                    crypto.randomUUID(),
                                    'system',
                                    'Aviso do Sistema: Chamadas repetidas da mesma ferramenta foram interrompidas para evitar loop de execução. Por favor, resuma as evidências já obtidas e forneça uma resposta conclusiva ao usuário.'
                                )
                            );

                            const fallbackDecision = await withSpan(
                                'agent.llm_call:loop_detected_fallback',
                                async () => generateLlmWithTimeout(assembledContext, [])
                            );

                            finalResponseText = fallbackDecision.type === 'text'
                                ? fallbackDecision.content
                                : 'Interrompemos a análise para evitar repetição de ações. Resumo das evidências coletadas.';
                            status = 'max_iterations';
                            break;
                        }

                        iteration++;
                        run.iterations = iteration;

                        log.info({ iteration, tool: toolCall.name }, 'LLM solicitou chamada de ferramenta.');
                        agentToolCallsTotal.inc({ tenantId: input.tenantId, tool: toolCall.name });

                        const toolStartTime = Date.now();
                        let toolResult: any;
                        let toolError: string | undefined;
                        let circuitBreakerBroke = false;

                        try {
                            toolResult = await withSpan(
                                `agent.tool_execution:${toolCall.name}`,
                                {
                                    attributes: {
                                        'agent.tool_name': toolCall.name,
                                        'agent.iteration': iteration,
                                    },
                                },
                                async () => input.mcpClient.executeTool(toolCall)
                            );
                        } catch (err: any) {
                            toolError = err?.message ?? (typeof err === 'string' ? err : JSON.stringify(err));
                            log.error({ err, tool: toolCall.name }, 'Erro ao executar ferramenta via MCP.');
                            toolResult = { error: `Falha na execução da ferramenta: ${toolError}` };

                            if (err instanceof CircuitBreakerOpenError || err?.name === 'CircuitBreakerOpenError') {
                                circuitBreakerBroke = true;
                            }
                        }

                        const toolDurationMs = Date.now() - toolStartTime;
                        const record: ToolCallRecord = {
                            toolName: toolCall.name,
                            args: toolCall.parameters as Record<string, unknown>,
                            result: toolResult,
                            error: toolError,
                            durationMs: toolDurationMs
                        };
                        run.recordToolCall(record);

                        // Se o circuito abriu durante a chamada, interrompe ferramentas e faz fallback
                        if (circuitBreakerBroke) {
                            log.warn('Circuit Breaker abriu durante execução de tool. Efetuando fallback sem ferramentas.');
                            assembledContext.addMessage(
                                new Message(
                                    crypto.randomUUID(),
                                    'system',
                                    'Aviso do Sistema: O serviço de ferramentas externas ficou indisponível (circuito aberto). Conclua a resposta com as informações disponíveis.'
                                )
                            );
                            const fallbackDecision = await withSpan(
                                'agent.llm_call:circuit_breaker_fallback',
                                async () => generateLlmWithTimeout(assembledContext, [])
                            );
                            finalResponseText = fallbackDecision.type === 'text'
                                ? fallbackDecision.content
                                : 'O serviço externo está temporariamente indisponível.';
                            status = 'completed';
                            break;
                        }

                        // Sanitiza e trunca a saída da ferramenta para economia de tokens e mitigação de ruído
                        const sanitizedToolOutput = this.toolOutputSanitizer.sanitizeToString(toolResult, {
                            maxLines: this.executionPolicy.maxToolOutputLines,
                            maxChars: this.executionPolicy.maxToolOutputChars,
                        });

                        // Adiciona o resultado sanitizado da ferramenta ao contexto para a próxima iteração
                        assembledContext.addMessage(
                            new Message(crypto.randomUUID(), 'system', sanitizedToolOutput)
                        );

                        if (timeoutTriggered || cancelledTriggered) {
                            break;
                        }

                        const elapsedAfterTool = Date.now() - startTime;
                        const remainingAfterTool = this.executionPolicy.maxRunTimeMs - elapsedAfterTool;

                        if (remainingAfterTool <= this.executionPolicy.timeoutDrainMarginMs) {
                            log.warn(
                                {
                                    elapsedAfterTool,
                                    remainingAfterTool,
                                    timeoutDrainMarginMs: this.executionPolicy.timeoutDrainMarginMs,
                                    iteration
                                },
                                'Tempo limite de execução próximo do fim antes da próxima chamada ao LLM (Graceful Drain). Removendo ferramentas para forçar síntese.'
                            );
                            rootSpan.setAttribute('agent.graceful_drain', true);

                            assembledContext.addMessage(
                                new Message(
                                    crypto.randomUUID(),
                                    'system',
                                    'Aviso do Sistema: O tempo limite de execução está próximo do fim. Não utilize mais ferramentas. Resuma imediatamente as evidências, logs e métricas coletados até agora e apresente suas conclusões e recomendações ao operador.'
                                )
                            );

                            const drainTimeoutMs = Math.max(1000, remainingAfterTool - 1000);
                            try {
                                currentDecision = await withSpan(
                                    'agent.llm_call:graceful_drain',
                                    {
                                        attributes: {
                                            'agent.iteration': iteration,
                                            'agent.is_drain': true,
                                        },
                                    },
                                    async () => generateLlmWithTimeout(assembledContext, [], drainTimeoutMs)
                                );
                                gracefulDrainExecuted = true;
                            } catch (drainErr) {
                                log.warn({ err: drainErr }, 'Falha na chamada do LLM em graceful drain. Usando resposta padrão.');
                                finalResponseText = 'A análise foi concluída preventivamente antes do tempo limite. As evidências parciais foram registradas.';
                                gracefulDrainExecuted = true;
                                status = 'completed';
                                break;
                            }
                        } else {
                            currentDecision = await withSpan(
                                'agent.llm_call',
                                {
                                    attributes: {
                                        'agent.iteration': iteration,
                                    },
                                },
                                async () => generateLlmWithTimeout(assembledContext, resolvedTools)
                            );
                        }
                    }

                    // 4. Resolução da resposta final, cancelamento, timeout global ou fallback de iterações
                    if (cancelledTriggered) {
                        log.warn('Execução do AgentHarness cancelada via AbortSignal.');
                        status = 'cancelled';
                        finalResponseText = finalResponseText || 'Execução cancelada pelo chamador.';
                    } else if (timeoutTriggered && !gracefulDrainExecuted) {
                        log.warn('Execução do AgentHarness abortada por atingir timeout global.');
                        status = 'timeout';
                        finalResponseText = finalResponseText || 'Tempo limite de execução atingido. A operação foi interrompida.';
                    } else if (finalResponseText) {
                        // já definido pelo fallback de circuit breaker, detector de loop ou graceful drain
                    } else if (currentDecision.type === 'text') {
                        finalResponseText = currentDecision.content;
                        status = 'completed';
                    } else if (iteration >= this.executionPolicy.maxIterations) {
                        log.warn({ maxIterations: this.executionPolicy.maxIterations }, 'Limite de iterações atingido no Harness.');
                        status = 'max_iterations';
                        
                        assembledContext.addMessage(
                            new Message(
                                crypto.randomUUID(),
                                'system',
                                'Limite de chamadas de ferramentas atingido. Resuma as informações coletadas e responda ao usuário.'
                            )
                        );

                        const fallback = await withSpan(
                            'agent.llm_call:fallback',
                            async () => generateLlmWithTimeout(assembledContext, [])
                        );
                        finalResponseText = fallback.type === 'text'
                            ? fallback.content
                            : 'Desculpe, não consegui completar a análise no momento.';
                    }

                    run.finalResponse = finalResponseText;
                    run.finish(status);
                    rootSpan.setAttribute('agent.status', status);
                    rootSpan.setAttribute('agent.iterations', run.iterations);
                    rootSpan.setAttribute('agent.total_tokens', run.totalTokens);
                    rootSpan.setAttribute('agent.cost_usd', run.costUsd);

                    // 5. Salva o contexto atualizado na Short-Term Memory (Redis)
                    if (this.shortTermMemory && finalResponseText) {
                        assembledContext.addMessage(
                            new Message(crypto.randomUUID(), 'assistant', finalResponseText)
                        );
                        await withSpan(
                            'agent.short_term_memory.save',
                            async () => {
                                await this.shortTermMemory!.set(
                                    input.workspaceId,
                                    input.threadId,
                                    assembledContext.messages
                                );
                            }
                        );
                    }

                    // 6. Promoção Assíncrona de Memória (BullMQ) - Não bloqueia resposta ao usuário
                    if (this.queueService && finalResponseText && status === 'completed') {
                        const messagesPayload = assembledContext.messages.map(m => ({
                            role: m.role,
                            content: m.content,
                        }));

                        this.queueService.dispatchMemoryPromotion(
                            input.tenantId,
                            input.workspaceId,
                            input.threadId,
                            messagesPayload
                        ).catch(err => {
                            log.error({ err }, 'Erro ao enfileirar job de promoção de memória.');
                        });
                    }

                    // 7. Persistência do AgentRun no MongoDB
                    if (this.agentRunRepository) {
                        await this.agentRunRepository.save(run).catch(err => {
                            log.error({ err, runId }, 'Erro ao persistir AgentRun.');
                        });
                    }

                    // 8. Auto-Avaliação Assíncrona (BullMQ)
                    const isSelfEvalEnabled = process.env.SELF_EVALUATION_ENABLED !== 'false';
                    const durationMs = Date.now() - startTime;
                    if (this.queueService && typeof this.queueService.dispatchEvaluation === 'function' && finalResponseText && status === 'completed' && isSelfEvalEnabled) {
                        this.queueService.dispatchEvaluation(
                            run.id,
                            input.tenantId,
                            input.workspaceId,
                            {
                                threadId: input.threadId,
                                userMessage: input.userMessage,
                                finalResponse: finalResponseText,
                                iterations: run.iterations,
                                toolCalls: run.toolCalls,
                                llmCalls: run.llmCalls,
                                totalInputTokens: run.totalInputTokens,
                                totalOutputTokens: run.totalOutputTokens,
                                totalTokens: run.totalTokens,
                                costUsd: run.costUsd,
                                durationMs,
                                memoriesInjected: run.memoriesInjected,
                                contextUtilization: run.contextUtilization,
                                agentVersion: run.agentVersion,
                            }
                        ).catch(err => {
                            log.error({ err, runId }, 'Erro ao enfileirar job de auto-avaliação.');
                        });
                    }

                    // 9. Métricas do Prometheus
                    const durationSeconds = durationMs / 1000;
                    agentRunsTotal.inc({ tenantId: input.tenantId, status });
                    agentRunDurationSeconds.observe({ tenantId: input.tenantId, status }, durationSeconds);

                    log.info({ durationMs, iterations: run.iterations, status }, 'Execução do Agent Harness concluída.');

                    return {
                        runId,
                        response: finalResponseText,
                        iterations: run.iterations,
                        toolCalls: run.toolCalls,
                        status,
                        durationMs,
                        metadata: resolvedMetadata,
                        tokens: {
                            inputTokens: run.totalInputTokens,
                            outputTokens: run.totalOutputTokens,
                            totalTokens: run.totalTokens,
                            costUsd: run.costUsd,
                        },
                    };
                } catch (error: any) {
                    const durationMs = Date.now() - startTime;
                    const errorMessage = error?.message ?? String(error);
                    if (cancelledTriggered) {
                        run.finish('cancelled');
                        rootSpan.setAttribute('agent.status', 'cancelled');

                        if (this.agentRunRepository) {
                            await this.agentRunRepository.save(run).catch(err => {
                                log.error({ err, runId }, 'Erro ao persistir AgentRun cancelado.');
                            });
                        }

                        log.warn({ durationMs }, 'Execução do Agent Harness cancelada via AbortSignal.');

                        agentRunsTotal.inc({ tenantId: input.tenantId, status: 'cancelled' });
                        agentRunDurationSeconds.observe({ tenantId: input.tenantId, status: 'cancelled' }, durationMs / 1000);

                        return {
                            runId,
                            response: 'Execução cancelada pelo chamador.',
                            iterations: run.iterations,
                            toolCalls: run.toolCalls,
                            status: 'cancelled',
                            durationMs,
                            metadata: resolvedMetadata,
                            tokens: {
                                inputTokens: run.totalInputTokens,
                                outputTokens: run.totalOutputTokens,
                                totalTokens: run.totalTokens,
                                costUsd: run.costUsd,
                            },
                        };
                    }

                    run.finish('failed', errorMessage);
                    rootSpan.setAttribute('agent.status', 'failed');
                    rootSpan.setAttribute('agent.error', errorMessage);

                    if (this.agentRunRepository) {
                        await this.agentRunRepository.save(run).catch(err => {
                            log.error({ err, runId }, 'Erro ao persistir AgentRun com falha.');
                        });
                    }

                    log.error({ err: error, durationMs }, 'Erro durante a execução do Agent Harness.');

                    agentRunsTotal.inc({ tenantId: input.tenantId, status: 'failed' });
                    agentRunsFailedTotal.inc({ tenantId: input.tenantId, reason: errorMessage });
                    agentRunDurationSeconds.observe({ tenantId: input.tenantId, status: 'failed' }, durationMs / 1000);

                    return {
                        runId,
                        response: 'Ocorreu um erro ao processar sua solicitação.',
                        iterations: run.iterations,
                        toolCalls: run.toolCalls,
                        status: 'failed',
                        durationMs,
                        error: errorMessage,
                        metadata: resolvedMetadata,
                        tokens: {
                            inputTokens: run.totalInputTokens,
                            outputTokens: run.totalOutputTokens,
                            totalTokens: run.totalTokens,
                            costUsd: run.costUsd,
                        },
                    };
                } finally {
                    clearTimeout(globalTimeoutTimer);
                    input.signal?.removeEventListener('abort', onExternalAbort);
                }
            }
        );
    }
}
