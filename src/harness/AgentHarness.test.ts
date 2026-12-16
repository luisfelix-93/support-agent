import { describe, it, expect, vi } from 'vitest';
import { AgentHarness, getToolCallSignature } from './AgentHarness.js';

const { mockLogError, mockLogger } = vi.hoisted(() => {
    const logError = vi.fn();
    const loggerObj: any = {
        info: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
        error: logError,
        child: vi.fn(),
    };
    loggerObj.child.mockReturnValue(loggerObj);
    return { mockLogError: logError, mockLogger: loggerObj };
});

vi.mock('../config/logger.js', () => ({
    logger: mockLogger,
}));
import { InfrastructureToolDeduplicationStrategy } from '../domain/workflows/InfrastructureToolDeduplicationStrategy.js';
import { ChatContext } from '../domain/ChatContext.js';
import { Message } from '../domain/Message.js';
import type { ILLMProvider } from '../domain/ports/ILLMProvider.js';
import type { IMCPClient } from '../domain/ports/IMCPClient.js';
import type { IQueueService } from '../domain/ports/IQueueService.js';
import type { IAgentRunRepository } from '../domain/ports/IAgentRunRepository.js';

describe('AgentHarness', () => {
    const makeMocks = () => {
        const llmProvider: ILLMProvider = {
            generateResponse: vi.fn()
        };

        const mcpClient: IMCPClient = {
            connect: vi.fn(),
            isConnected: vi.fn().mockReturnValue(true),
            listTools: vi.fn().mockResolvedValue({ tools: [] }),
            executeTool: vi.fn().mockResolvedValue({ result: 'ok' }),
            close: vi.fn()
        };

        const queueService: IQueueService = {
            dispatchMessageProcessing: vi.fn().mockResolvedValue(undefined),
            dispatchMemoryPromotion: vi.fn().mockResolvedValue(undefined),
            dispatchEvaluation: vi.fn().mockResolvedValue(undefined),
        };

        const agentRunRepository: IAgentRunRepository = {
            save: vi.fn().mockResolvedValue(undefined),
            findByRunId: vi.fn().mockResolvedValue(null),
            findByTenant: vi.fn().mockResolvedValue([]),
            findBySessionId: vi.fn().mockResolvedValue([]),
            aggregateCostByTenant: vi.fn().mockResolvedValue([]),
            aggregateToolAnalytics: vi.fn().mockResolvedValue([]),
            aggregateLLMAnalytics: vi.fn().mockResolvedValue([]),
        };

        return { llmProvider, mcpClient, queueService, agentRunRepository };
    };

    it('deve executar o fluxo de texto e retornar resultado completed', async () => {
        const { llmProvider, mcpClient } = makeMocks();
        vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
            type: 'text',
            content: 'Olá! Sou seu agente de suporte.'
        });

        const harness = new AgentHarness();
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Olá',
            context,
            llmProvider,
            mcpClient
        });

        expect(result.status).toBe('completed');
        expect(result.response).toBe('Olá! Sou seu agente de suporte.');
        expect(result.iterations).toBe(0);
        expect(result.toolCalls).toHaveLength(0);
        expect(result.tokens).toBeDefined();
        expect(result.tokens?.totalTokens).toBeGreaterThanOrEqual(0);
    });

    it('deve executar o fluxo de ferramenta (tool_call) e resolver texto final', async () => {
        const { llmProvider, mcpClient } = makeMocks();
        vi.mocked(llmProvider.generateResponse)
            .mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'consultar_pedido', parameters: { id: 123 } } as any
            })
            .mockResolvedValueOnce({
                type: 'text',
                content: 'Seu pedido #123 está a caminho.'
            });

        vi.mocked(mcpClient.executeTool).mockResolvedValueOnce({ status: 'enviado' });

        const harness = new AgentHarness();
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Onde está meu pedido 123?',
            context,
            llmProvider,
            mcpClient
        });

        expect(result.status).toBe('completed');
        expect(result.iterations).toBe(1);
        expect(result.toolCalls).toHaveLength(1);
        expect(result.toolCalls[0].toolName).toBe('consultar_pedido');
        expect(result.response).toBe('Seu pedido #123 está a caminho.');
    });

    it('deve respeitar maxIterations e gerar fallback se excedido', async () => {
        const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
        const { llmProvider, mcpClient } = makeMocks();

        const policy = new ExecutionPolicy({ maxIterations: 1 });

        vi.mocked(llmProvider.generateResponse)
            .mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'tool_loop_1', parameters: {} } as any
            })
            .mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'tool_loop_2', parameters: {} } as any
            })
            .mockResolvedValueOnce({
                type: 'text',
                content: 'Resumo das informações.'
            });

        const harness = new AgentHarness(policy);
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Loop',
            context,
            llmProvider,
            mcpClient
        });

        expect(result.status).toBe('max_iterations');
        expect(result.response).toBe('Resumo das informações.');
    });

    it('deve realizar fallback sem ferramentas caso o Circuit Breaker já esteja aberto no início', async () => {
        const { llmProvider, mcpClient } = makeMocks();
        (mcpClient as any).getCircuitBreaker = vi.fn().mockReturnValue({
            isOpen: () => true
        });

        vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
            type: 'text',
            content: 'Serviço temporariamente indisponível.'
        });

        const harness = new AgentHarness();
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Consultar API',
            context,
            llmProvider,
            mcpClient,
            tools: [{ name: 'qualquer_ferramenta' }]
        });

        expect(result.status).toBe('completed');
        expect(result.response).toBe('Serviço temporariamente indisponível.');
        expect(mcpClient.executeTool).not.toHaveBeenCalled();
    });

    it('deve efetuar fallback caso o Circuit Breaker abra durante a chamada de tool', async () => {
        const { CircuitBreakerOpenError } = await import('../infrastructure/resilience/CircuitBreaker.js');
        const { llmProvider, mcpClient } = makeMocks();

        vi.mocked(llmProvider.generateResponse)
            .mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'fragile_tool', parameters: {} } as any
            })
            .mockResolvedValueOnce({
                type: 'text',
                content: 'Circuito abriu, então respondi com fallback.'
            });

        vi.mocked(mcpClient.executeTool).mockRejectedValueOnce(
            new CircuitBreakerOpenError('mcp-circuit', 5000)
        );

        const harness = new AgentHarness();
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Testar CB aberto no meio',
            context,
            llmProvider,
            mcpClient,
            tools: [{ name: 'fragile_tool' }]
        });

        expect(result.status).toBe('completed');
        expect(result.response).toBe('Circuito abriu, então respondi com fallback.');
        expect(result.toolCalls[0].error).toContain('Circuito está ABERTO');
    });

    it('deve abortar e retornar falha quando o timeout global for atingido', async () => {
        const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
        const { llmProvider, mcpClient } = makeMocks();

        // Configura timeout global minúsculo (10ms)
        const policy = new ExecutionPolicy({ maxRunTimeMs: 10, llmTimeoutMs: 50 });

        vi.mocked(llmProvider.generateResponse).mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 30));
            return { type: 'text', content: 'Demorou demais' };
        });

        const harness = new AgentHarness(policy);
        const context = new ChatContext('thread-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            userMessage: 'Teste timeout',
            context,
            llmProvider,
            mcpClient
        });

        expect(result.status).toBe('timeout');
        expect(result.response).toContain('Tempo limite');
    });

    it('deve cancelar a execução imediatamente quando AbortSignal já estiver abortado', async () => {
        const mocks = makeMocks();
        const abortController = new AbortController();
        abortController.abort();

        const harness = new AgentHarness(
            undefined,
            mocks.agentRunRepository,
            mocks.queueService
        );
        const context = new ChatContext('thread-cancel-pre', 'ws-cancel');

        const result = await harness.run({
            tenantId: 'tenant-cancel',
            workspaceId: 'ws-cancel',
            threadId: 'thread-cancel-pre',
            userMessage: 'Cancelar antes de iniciar',
            context,
            llmProvider: mocks.llmProvider,
            mcpClient: mocks.mcpClient,
            signal: abortController.signal,
        });

        expect(result.status).toBe('cancelled');
        expect(mocks.llmProvider.generateResponse).not.toHaveBeenCalled();
        expect(mocks.agentRunRepository.save).toHaveBeenCalledTimes(1);
        expect(vi.mocked(mocks.agentRunRepository.save).mock.calls[0][0].status).toBe('cancelled');
    });

    it('deve cancelar a execução em andamento quando AbortSignal for acionado', async () => {
        const mocks = makeMocks();
        const abortController = new AbortController();

        vi.mocked(mocks.llmProvider.generateResponse).mockImplementation(async () => {
            await new Promise((resolve) => setTimeout(resolve, 40));
            return { type: 'text', content: 'Resposta tardia' };
        });

        setTimeout(() => abortController.abort(), 10);

        const harness = new AgentHarness(
            undefined,
            mocks.agentRunRepository,
            mocks.queueService
        );
        const context = new ChatContext('thread-cancel-mid', 'ws-cancel');

        const result = await harness.run({
            tenantId: 'tenant-cancel',
            workspaceId: 'ws-cancel',
            threadId: 'thread-cancel-mid',
            userMessage: 'Cancelar durante execução',
            context,
            llmProvider: mocks.llmProvider,
            mcpClient: mocks.mcpClient,
            signal: abortController.signal,
        });

        expect(result.status).toBe('cancelled');
        expect(mocks.agentRunRepository.save).toHaveBeenCalledTimes(1);
        expect(vi.mocked(mocks.agentRunRepository.save).mock.calls[0][0].status).toBe('cancelled');
    });

    it('deve acumular LLMCallRecord, persistir AgentRun e despachar auto-avaliação', async () => {
        const mocks = makeMocks();
        const harness = new AgentHarness(
            undefined,
            mocks.agentRunRepository,
            mocks.queueService
        );

        vi.mocked(mocks.llmProvider.generateResponse).mockResolvedValueOnce({
            type: 'text',
            content: 'Resposta avaliada',
            usage: {
                inputTokens: 120,
                outputTokens: 40,
                totalTokens: 160,
            },
        });

        (mocks.llmProvider as any).providerName = 'openai';
        (mocks.llmProvider as any).modelName = 'gpt-4o';

        const context = new ChatContext('thread-eval', 'ws-eval');
        const result = await harness.run({
            tenantId: 'tenant-eval',
            workspaceId: 'ws-eval',
            threadId: 'thread-eval',
            userMessage: 'Como funciona o suporte?',
            context,
            llmProvider: mocks.llmProvider,
            mcpClient: mocks.mcpClient,
        });

        expect(result.status).toBe('completed');
        expect(mocks.agentRunRepository.save).toHaveBeenCalledTimes(1);

        const savedRun = vi.mocked(mocks.agentRunRepository.save).mock.calls[0][0];
        expect(savedRun.id).toBe(result.runId);
        expect(savedRun.tenantId).toBe('tenant-eval');
        expect(savedRun.userMessage).toBe('Como funciona o suporte?');
        expect(savedRun.finalResponse).toBe('Resposta avaliada');
        expect(savedRun.totalTokens).toBe(160);
        expect(savedRun.llmCalls).toHaveLength(1);
        expect(savedRun.llmCalls[0].provider).toBe('openai');
        expect(savedRun.llmCalls[0].model).toBe('gpt-4o');
        expect(savedRun.costUsd).toBeGreaterThan(0);

        expect(mocks.queueService.dispatchEvaluation).toHaveBeenCalledWith(
            result.runId,
            'tenant-eval',
            'ws-eval',
            expect.objectContaining({
                userMessage: 'Como funciona o suporte?',
                finalResponse: 'Resposta avaliada',
                totalTokens: 160,
            })
        );
    });

    it('deve injetar systemInstructions no contexto quando preAssembledContext for falso e salvar playbookIds no AgentRun', async () => {
        const mocks = makeMocks();

        vi.mocked(mocks.llmProvider.generateResponse).mockResolvedValueOnce({
            type: 'text',
            content: 'Investigação de playbook concluída.',
        });

        const harness = new AgentHarness(
            undefined,
            mocks.agentRunRepository,
            mocks.queueService
        );

        const context = new ChatContext('thread-pb', 'ws-pb');
        const result = await harness.run({
            tenantId: 'tenant-pb',
            workspaceId: 'ws-pb',
            threadId: 'thread-pb',
            userMessage: 'Erro 500 no checkout',
            context,
            llmProvider: mocks.llmProvider,
            mcpClient: mocks.mcpClient,
            agent: {
                id: 'sre-investigation',
                systemInstructions: 'DIRETRIZ DE INVESTIGAÇÃO DE ERRO 500',
                metadata: { playbookIds: ['api-error', 'latency'] },
            },
        });

        expect(result.status).toBe('completed');
        expect(result.metadata?.playbookIds).toEqual(['api-error', 'latency']);
        const llmContext = vi.mocked(mocks.llmProvider.generateResponse).mock.calls[0][0] as ChatContext;
        expect(llmContext.messages[0]).toEqual(
            expect.objectContaining({
                role: 'system',
                content: 'DIRETRIZ DE INVESTIGAÇÃO DE ERRO 500',
            })
        );

        expect(mocks.agentRunRepository.save).toHaveBeenCalledTimes(1);
        const savedRun = vi.mocked(mocks.agentRunRepository.save).mock.calls[0][0];
        expect(savedRun.playbookIds).toEqual(['api-error', 'latency']);
    });

    it('deve vincular sessionId ao AgentRun e retornar tokens acumulados no AgentRunResult', async () => {
        const mocks = makeMocks();
        vi.mocked(mocks.llmProvider.generateResponse).mockResolvedValueOnce({
            type: 'text',
            content: 'Análise concluída com sucesso.',
            usage: {
                inputTokens: 150,
                outputTokens: 50,
                totalTokens: 200,
            }
        });

        const harness = new AgentHarness(
            undefined,
            mocks.agentRunRepository,
            mocks.queueService
        );
        const context = new ChatContext('thread-sess-1', 'ws-1');

        const result = await harness.run({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-sess-1',
            sessionId: 'sess-abc-999',
            userMessage: 'Investigar latency',
            context,
            llmProvider: mocks.llmProvider,
            mcpClient: mocks.mcpClient,
        });

        expect(result.status).toBe('completed');
        expect(result.tokens).toEqual({
            inputTokens: 150,
            outputTokens: 50,
            totalTokens: 200,
            costUsd: expect.any(Number),
        });

        expect(mocks.agentRunRepository.save).toHaveBeenCalledTimes(1);
        const savedRun = vi.mocked(mocks.agentRunRepository.save).mock.calls[0][0];
        expect(savedRun.sessionId).toBe('sess-abc-999');
        expect(savedRun.totalTokens).toBe(200);
    });

    describe('Fase 9B: Detector de Estagnação & Trava Anti-Loop', () => {
        it('getToolCallSignature deve gerar assinatura canônica normalizada ordenando chaves recursivamente', () => {
            const sig1 = getToolCallSignature({
                name: 'consultar_k8s',
                parameters: { namespace: 'default', pod: 'api-1', options: { tail: 100, follow: false } }
            });
            const sig2 = getToolCallSignature({
                name: 'consultar_k8s',
                parameters: { pod: 'api-1', namespace: 'default', options: { follow: false, tail: 100 } }
            });

            expect(sig1).toBe(sig2);
            expect(sig1).toBe('consultar_k8s:{"namespace":"default","options":{"follow":false,"tail":100},"pod":"api-1"}');
        });

        it('deve permitir execução até 12 iterações quando chamadas de ferramentas progridem normalmente', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 12 });

            // Simula 12 decisões com ferramentas diferentes e depois resposta de texto
            for (let i = 1; i <= 12; i++) {
                vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: `tool_step_${i}`, parameters: { step: i } } as any
                });
            }
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Investigação aprofundada de 12 passos concluída.'
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-deep-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-deep-1',
                userMessage: 'Analisar incidente complexo',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'tool_step' }]
            });

            expect(result.status).toBe('completed');
            expect(result.iterations).toBe(12);
            expect(result.toolCalls).toHaveLength(12);
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(12);
            expect(result.response).toBe('Investigação aprofundada de 12 passos concluída.');
        });

        it('deve abortar precocemente ao detectar chamadas consecutivas idênticas e acionar fallback de síntese', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 12, maxIdenticalToolCalls: 2 });

            // 1ª chamada: ferramenta A com args { pod: 'auth-pod' } -> executa
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'get_logs', parameters: { pod: 'auth-pod' } } as any
            });

            // 2ª chamada: exatamente a mesma ferramenta com mesmos args -> deve disparar loop_detected
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'get_logs', parameters: { pod: 'auth-pod' } } as any
            });

            // Fallback: chamado sem ferramentas para resumir
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Síntese das evidências obtidas antes da interrupção do loop.'
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-loop-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-loop-1',
                userMessage: 'Investigar repetição',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'get_logs' }]
            });

            expect(result.status).toBe('max_iterations');
            expect(result.response).toBe('Síntese das evidências obtidas antes da interrupção do loop.');
            // MCP só deve ter sido executado 1 vez (a 2ª chamada foi barrada pela trava anti-loop)
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(1);
            expect(result.iterations).toBe(1);
            // Fallback deve ter sido chamado com array vazio de tools
            expect(vi.mocked(llmProvider.generateResponse).mock.calls[2][1]).toEqual([]);
        });

        it('deve resetar o contador consecutivo quando ferramentas alternam normalmente', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 12, maxIdenticalToolCalls: 2 });

            // 1. Tool A
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'tool_A', parameters: { id: 1 } } as any
            });
            // 2. Tool B (diferente -> reseta contador)
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'tool_B', parameters: { id: 1 } } as any
            });
            // 3. Tool A novamente (não consecutiva -> permitida)
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'tool_A', parameters: { id: 1 } } as any
            });
            // 4. Texto final
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Finalizado sem disparar loop.'
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-alternate-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-alternate-1',
                userMessage: 'Testar alternância',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'tool_A' }, { name: 'tool_B' }]
            });

            expect(result.status).toBe('completed');
            expect(result.iterations).toBe(3);
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(3);
            expect(result.response).toBe('Finalizado sem disparar loop.');
        });
    });

    describe('Fase 11A: Detector de Repetição Semântica & Anti-Loop por Alvo (com estratégia injetada)', () => {
        it('deve abortar precocemente ao detectar chamadas da mesma ferramenta sobre o mesmo alvo variando apenas parâmetros cosméticos', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 12, maxIdenticalToolCalls: 2 });

            // 1ª chamada: discover_postgres_schema em attendances com output_format=json
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: {
                    name: 'discover_postgres_schema',
                    parameters: { table_name: 'attendances', output_format: 'json' }
                } as any
            });

            // 2ª chamada: mesma ferramenta na mesma tabela, mas mudando schema_name e output_format=markdown
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: {
                    name: 'discover_postgres_schema',
                    parameters: { table_name: 'attendances', schema_name: 'public', output_format: 'markdown' }
                } as any
            });

            // Fallback de síntese
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Síntese das evidências após interrupção de repetição semântica.'
            });

            const harness = new AgentHarness(
                policy,
                undefined,
                undefined,
                undefined,
                new InfrastructureToolDeduplicationStrategy()
            );
            const context = new ChatContext('thread-sem-loop-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-sem-loop-1',
                userMessage: 'Descobrir esquema de attendances',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'discover_postgres_schema' }]
            });

            expect(result.status).toBe('max_iterations');
            expect(result.response).toBe('Síntese das evidências após interrupção de repetição semântica.');
            // MCP só deve ter sido executado 1 vez (a 2ª chamada foi bloqueada pelo detector semântico)
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(1);
            expect(result.iterations).toBe(1);
        });

        it('deve permitir chamadas consecutivas da mesma ferramenta se o alvo do recurso for diferente', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 12, maxIdenticalToolCalls: 2 });

            // 1ª chamada: attendances
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: {
                    name: 'discover_postgres_schema',
                    parameters: { table_name: 'attendances' }
                } as any
            });

            // 2ª chamada: users (recurso diferente)
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: {
                    name: 'discover_postgres_schema',
                    parameters: { table_name: 'users' }
                } as any
            });

            // 3ª chamada: resposta de texto final
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Esquemas de attendances e users obtidos com sucesso.'
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-sem-ok-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-sem-ok-1',
                userMessage: 'Descobrir esquemas',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'discover_postgres_schema' }]
            });

            expect(result.status).toBe('completed');
            expect(result.iterations).toBe(2);
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(2);
            expect(result.response).toBe('Esquemas de attendances e users obtidos com sucesso.');
        });
    });

    describe('Fase 11B: Síntese Graciosa por Proximidade de Timeout Global (Graceful Timeout Drain)', () => {
        it('deve acionar Graceful Drain ao atingir margem de timeout antes de executar tool e sintetizar resposta', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({
                maxRunTimeMs: 10000,
                timeoutDrainMarginMs: 3000,
            });

            let currentMockTime = 1000000;
            const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentMockTime);

            // 1ª chamada: LLM pede tool, mas consome tempo suficiente para aproximar do timeout
            vi.mocked(llmProvider.generateResponse).mockImplementationOnce(async () => {
                currentMockTime = 1007500; // elapsed = 7500ms, remaining = 2500ms <= 3000ms
                return {
                    type: 'tool_call',
                    tool: {
                        name: 'query_postgres',
                        parameters: { query: 'SELECT count(*) FROM logs' },
                    } as any,
                };
            });

            // Chamada de síntese do drain (tools=[])
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Síntese de emergência: tempo limite próximo do fim.',
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-drain-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-drain-1',
                userMessage: 'Analisar logs com pressa',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'query_postgres' }],
            });

            dateSpy.mockRestore();

            expect(result.status).toBe('completed');
            expect(result.response).toBe('Síntese de emergência: tempo limite próximo do fim.');
            // A ferramenta NÃO deve ter sido executada pois o tempo restante estava abaixo da margem
            expect(mcpClient.executeTool).not.toHaveBeenCalled();
            // A segunda chamada ao LLM deve ter recebido ferramentas vazias []
            expect(vi.mocked(llmProvider.generateResponse)).toHaveBeenLastCalledWith(
                expect.anything(),
                []
            );
        });

        it('deve acionar Graceful Drain após execução de tool quando tempo restante atinge a margem', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({
                maxRunTimeMs: 10000,
                timeoutDrainMarginMs: 3000,
            });

            let currentMockTime = 1000000;
            const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentMockTime);

            // 1ª chamada: tool call
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: {
                    name: 'query_postgres',
                    parameters: { query: 'SELECT 1' },
                } as any,
            });

            // Tool executa e consome tempo aproximando da margem de timeout
            vi.mocked(mcpClient.executeTool).mockImplementationOnce(async () => {
                currentMockTime = 1007500; // após tool: elapsed = 7500ms, remaining = 2500ms <= 3000ms
                return { rows: [{ col: 1 }] };
            });

            // 2ª chamada: síntese do drain (tools=[])
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Síntese das evidências após execução da primeira query.',
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-drain-2', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-drain-2',
                userMessage: 'Executar e resumir',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'query_postgres' }],
            });

            dateSpy.mockRestore();

            expect(result.status).toBe('completed');
            expect(result.response).toBe('Síntese das evidências após execução da primeira query.');
            expect(mcpClient.executeTool).toHaveBeenCalledTimes(1);
            expect(vi.mocked(llmProvider.generateResponse)).toHaveBeenLastCalledWith(
                expect.anything(),
                []
            );
        });

        it('deve lidar graciosamente com falha de LLM durante o drain e retornar resposta textual segura com status completed', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({
                maxRunTimeMs: 10000,
                timeoutDrainMarginMs: 3000,
            });

            let currentMockTime = 1000000;
            const dateSpy = vi.spyOn(Date, 'now').mockImplementation(() => currentMockTime);

            vi.mocked(llmProvider.generateResponse)
                .mockImplementationOnce(async () => {
                    currentMockTime = 1008000; // remaining = 2000ms <= 3000ms
                    return {
                        type: 'tool_call',
                        tool: { name: 'query_postgres', parameters: { query: 'SELECT 1' } } as any,
                    };
                })
                .mockRejectedValueOnce(new Error('LLM indisponível no drain'));

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-drain-3', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-drain-3',
                userMessage: 'Executar teste de resiliência',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'query_postgres' }],
            });

            dateSpy.mockRestore();

            expect(result.status).toBe('completed');
            expect(result.response).toContain('concluída preventivamente');
        });
    });

    describe('Sanitização de saídas de ferramentas no contexto do LLM', () => {
        it('deve sanitizar payload ruidoso de ferramenta antes de injetar no contexto da próxima iteração', async () => {
            const { llmProvider, mcpClient, agentRunRepository } = makeMocks();
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const policy = new ExecutionPolicy({ maxToolOutputChars: 500 });

            // Iteração 0: LLM pede ferramenta
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'get_k8s_pod', parameters: { pod: 'auth-pod' } } as any
            });

            // Retorno bruto com metadados ruidosos de K8s
            const rawPodOutput = {
                metadata: {
                    name: 'auth-pod',
                    namespace: 'default',
                    managedFields: [{ manager: 'kube-controller', fieldsType: 'FieldsV1' }],
                    ownerReferences: [{ kind: 'ReplicaSet', name: 'auth-pod-rs' }]
                },
                status: {
                    phase: 'Running',
                    restartCount: 0
                }
            };
            vi.mocked(mcpClient.executeTool).mockResolvedValueOnce(rawPodOutput);

            // Iteração 1: LLM recebe contexto sanitizado e responde texto
            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Pod auth-pod está em estado Running.'
            });

            const harness = new AgentHarness(policy, agentRunRepository);
            const context = new ChatContext('thread-sanitized-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-sanitized-1',
                userMessage: 'Verifique o pod auth-pod',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'get_k8s_pod' }]
            });

            expect(result.status).toBe('completed');
            expect(result.iterations).toBe(1);

            // Verifica a chamada da segunda iteração ao LLM
            const secondCallContext = vi.mocked(llmProvider.generateResponse).mock.calls[1][0] as ChatContext;
            const toolSystemMsg = secondCallContext.messages.find(m => m.role === 'system' && m.content.includes('auth-pod'));
            expect(toolSystemMsg).toBeDefined();

            // O conteúdo injetado no contexto não deve conter managedFields nem ownerReferences
            expect(toolSystemMsg?.content).not.toContain('managedFields');
            expect(toolSystemMsg?.content).not.toContain('ownerReferences');
            expect(toolSystemMsg?.content).toContain('Running');

            // Porém a auditoria persistida no AgentRun deve preservar o payload bruto original
            expect(agentRunRepository.save).toHaveBeenCalled();
            const savedRun = vi.mocked(agentRunRepository.save).mock.calls[0][0];
            expect(savedRun.toolCalls[0].result).toEqual(rawPodOutput);
        });

        it('deve truncar saída textual excessivamente longa respeitando maxToolOutputLines', async () => {
            const { llmProvider, mcpClient } = makeMocks();
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const policy = new ExecutionPolicy({ maxToolOutputLines: 10 });

            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'tool_call',
                tool: { name: 'fetch_logs', parameters: { service: 'api' } } as any
            });

            // 50 linhas de log
            const longLogs = Array.from({ length: 50 }, (_, i) => `log line #${i + 1}`).join('\n');
            vi.mocked(mcpClient.executeTool).mockResolvedValueOnce(longLogs);

            vi.mocked(llmProvider.generateResponse).mockResolvedValueOnce({
                type: 'text',
                content: 'Logs analisados.'
            });

            const harness = new AgentHarness(policy);
            const context = new ChatContext('thread-log-trunc-1', 'ws-1');

            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-log-trunc-1',
                userMessage: 'Buscar logs',
                context,
                llmProvider,
                mcpClient,
                tools: [{ name: 'fetch_logs' }]
            });

            expect(result.status).toBe('completed');

            const secondCallContext = vi.mocked(llmProvider.generateResponse).mock.calls[1][0] as ChatContext;
            const logSystemMsg = secondCallContext.messages.find(m => m.role === 'system' && m.content.includes('log line'));
            expect(logSystemMsg).toBeDefined();
            expect(logSystemMsg?.content).toContain('linhas intermediárias suprimidas para economia de contexto');
        });
    });

    describe('Fase 3B: Contratos padronizados, correlação e associação de tool calls', () => {
        it('deve propagar runId e correlationId, associar callId/iteration nas tool calls e preservar ordem das mensagens', async () => {
            const { llmProvider, mcpClient, agentRunRepository } = makeMocks();
            vi.mocked(llmProvider.generateResponse)
                .mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: 'query_logs', parameters: { service: 'checkout' } } as any,
                })
                .mockResolvedValueOnce({
                    type: 'text',
                    content: 'Logs verificados.',
                });

            vi.mocked(mcpClient.executeTool).mockResolvedValueOnce({ lines: ['ok'] });

            const harness = new AgentHarness(undefined, agentRunRepository);
            const context = new ChatContext('thread-corr', 'ws-1');
            context.addMessage(new Message('u-1', 'user', 'Verificar logs'));

            const result = await harness.run({
                runId: 'run-fixed-1',
                correlationId: 'corr-fixed-1',
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-corr',
                userMessage: 'Verificar logs',
                context,
                llmProvider,
                mcpClient,
                agent: {
                    id: 'sre-investigation',
                    systemInstructions: 'DIRETRIZ',
                    tools: [{ name: 'query_logs' }],
                },
            });

            expect(result.runId).toBe('run-fixed-1');
            expect(result.correlationId).toBe('corr-fixed-1');
            expect(result.partial).toBe(false);
            expect(result.toolCalls).toHaveLength(1);
            expect(result.toolCalls[0].callId).toBeTruthy();
            expect(result.toolCalls[0].iteration).toBe(1);
            expect(result.messages).toBeDefined();
            expect(result.messages![0].role).toBe('system');
            expect(result.messages![0].content).toBe('DIRETRIZ');
            expect(result.messages![1].id).toBe('u-1');
            expect(result.messages!.length).toBeGreaterThanOrEqual(3);
        });

        it('deve sinalizar partial=true quando execução encerrar por max_iterations ou cancelled', async () => {
            const { ExecutionPolicy } = await import('./ExecutionPolicy.js');
            const { llmProvider, mcpClient } = makeMocks();
            const policy = new ExecutionPolicy({ maxIterations: 1 });

            vi.mocked(llmProvider.generateResponse)
                .mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: 'tool_1', parameters: {} } as any,
                })
                .mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: 'tool_2', parameters: {} } as any,
                })
                .mockResolvedValueOnce({
                    type: 'text',
                    content: 'Parcial.',
                });

            const harness = new AgentHarness(policy);
            const maxIterResult = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-partial-1',
                userMessage: 'Loop parcial',
                context: new ChatContext('thread-partial-1', 'ws-1'),
                llmProvider,
                mcpClient,
            });

            expect(maxIterResult.status).toBe('max_iterations');
            expect(maxIterResult.partial).toBe(true);

            const abortController = new AbortController();
            abortController.abort();
            const cancelledResult = await harness.run({
                correlationId: 'corr-cancel',
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-partial-2',
                userMessage: 'Cancelado',
                context: new ChatContext('thread-partial-2', 'ws-1'),
                llmProvider,
                mcpClient,
                signal: abortController.signal,
            });

            expect(cancelledResult.status).toBe('cancelled');
            expect(cancelledResult.partial).toBe(true);
            expect(cancelledResult.correlationId).toBe('corr-cancel');
        });

        it('deve incluir provider e model no log.error quando ocorrer falha na chamada LLM', async () => {
            mockLogError.mockClear();
            const { llmProvider, mcpClient } = makeMocks();
            (llmProvider as any).providerName = 'github-copilot';
            (llmProvider as any).modelName = 'gpt-6.1-sol';

            const llmError = Object.assign(new Error('400 The requested model is not supported.'), {
                status: 400,
                code: 'model_not_supported',
            });
            vi.mocked(llmProvider.generateResponse).mockRejectedValueOnce(llmError);

            const harness = new AgentHarness();
            const result = await harness.run({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-err-1',
                userMessage: 'Analisar falha',
                context: new ChatContext('thread-err-1', 'ws-1'),
                llmProvider,
                mcpClient,
            });

            expect(result.status).toBe('failed');
            expect(mockLogError).toHaveBeenCalledWith(
                {
                    err: llmError,
                    durationMs: expect.any(Number),
                    provider: 'github-copilot',
                    model: 'gpt-6.1-sol',
                },
                'Erro durante a execução do Agent Harness.'
            );
        });
    });
});


