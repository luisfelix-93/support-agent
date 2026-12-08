import { describe, it, expect, vi } from 'vitest';
import { AgentOrchestrator } from './AgentOrchestrator.js';
import type { IAgentHarness, AgentRunResult } from '../domain/ports/IAgentHarness.js';
import type { ILLMProvider } from '../domain/ports/ILLMProvider.js';
import type { IMCPClient } from '../domain/ports/IMCPClient.js';
import { ChatContext } from '../domain/ChatContext.js';
import { Message } from '../domain/Message.js';
import { SessionSummary } from '../domain/workflows/SessionSummary.js';
import { EvidenceLedger } from '../domain/workflows/EvidenceLedger.js';

describe('AgentOrchestrator', () => {
    const makeMocks = () => {
        const harness: IAgentHarness = {
            run: vi.fn().mockResolvedValue({
                runId: 'run-1',
                response: 'Diagnóstico concluído.',
                iterations: 1,
                toolCalls: [],
                status: 'completed',
                durationMs: 50,
            } satisfies AgentRunResult),
        };

        const llmProvider: ILLMProvider = {
            generateResponse: vi.fn(),
        };

        const mcpClient: IMCPClient = {
            connect: vi.fn(),
            isConnected: vi.fn().mockReturnValue(true),
            listTools: vi.fn().mockResolvedValue({ tools: [{ name: 'loki_query_logs' }] }),
            executeTool: vi.fn(),
            close: vi.fn(),
        };

        return { harness, llmProvider, mcpClient };
    };

    it('deve avaliar playbooks, filtrar tools, preparar contexto via MemoryContextCoordinator e extrair SessionSummary', async () => {
        const { harness, llmProvider, mcpClient } = makeMocks();
        const assembledCtx = new ChatContext('thread-1', 'ws-1');
        assembledCtx.addMessage(new Message('m1', 'system', 'INSTRUÇÃO'));

        const memoryCoordinator: any = {
            prepareContext: vi.fn().mockResolvedValue({
                assembledContext: assembledCtx,
                memoriesInjected: 2,
                contextUtilization: 0.42,
            }),
            persistTurnMemory: vi.fn().mockResolvedValue(undefined),
        };

        const fakeSummary = new SessionSummary({
            runId: 'run-1',
            serviceName: 'checkout-api',
            rootCauseHypothesis: 'Pool esgotado',
            playbooksInvolved: ['api-error'],
            evidence: { logs: [], metrics: [] },
            recommendedActions: ['Aumentar pool'],
            generatedAt: new Date(),
        });

        const investigationEngine: any = {
            evaluate: vi.fn().mockReturnValue({
                playbookIds: ['api-error'],
                domains: ['observability', 'logs'],
                systemInstructions: 'DIRETRIZ SRE API',
                recommendedTools: ['loki_query_logs'],
                isIncident: true,
            }),
            hasSessionSummary: vi.fn().mockReturnValue(true),
            extractSessionSummary: vi.fn().mockReturnValue(fakeSummary),
            stripSessionSummary: vi.fn().mockReturnValue('Diagnóstico limpo sem bloco.'),
        };

        const orchestrator = new AgentOrchestrator(harness, memoryCoordinator, investigationEngine);
        const rawContext = new ChatContext('thread-1', 'ws-1');

        const result = await orchestrator.resolve({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            sessionId: 'sess-1',
            userMessage: 'Erro 500 na API',
            context: rawContext,
            llmProvider,
            mcpClient,
        });

        expect(investigationEngine.evaluate).toHaveBeenCalledWith('Erro 500 na API', rawContext);
        expect(mcpClient.listTools).toHaveBeenCalledWith({
            domains: ['observability', 'logs'],
            playbookIds: ['api-error'],
        });
        expect(memoryCoordinator.prepareContext).toHaveBeenCalledWith(
            expect.objectContaining({
                correlationId: expect.any(String),
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                userMessage: 'Erro 500 na API',
                context: rawContext,
                systemInstructions: 'DIRETRIZ SRE API',
            })
        );
        expect(harness.run).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                threadId: 'thread-1',
                sessionId: 'sess-1',
                context: assembledCtx,
                agent: expect.objectContaining({
                    id: 'sre-investigation',
                    systemInstructions: 'DIRETRIZ SRE API',
                    tools: [{ name: 'loki_query_logs' }],
                    metadata: {
                        memoriesInjected: 2,
                        contextUtilization: 0.42,
                        playbookIds: ['api-error'],
                    },
                }),
            })
        );
        expect(memoryCoordinator.persistTurnMemory).toHaveBeenCalledWith({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-1',
            assembledContext: assembledCtx,
            finalResponseText: 'Diagnóstico concluído.',
            status: 'completed',
        });
        expect(result.responseText).toBe('Diagnóstico limpo sem bloco.');
        expect(result.hadSummary).toBe(true);
        expect(result.extractedSummary).toBe(fakeSummary);
        expect(result.playbookIds).toEqual(['api-error']);
    });

    it('deve continuar com lista vazia de tools se mcpClient.listTools falhar e usar support-default sem incidente', async () => {
        const { harness, llmProvider, mcpClient } = makeMocks();
        vi.mocked(mcpClient.listTools).mockRejectedValueOnce(new Error('MCP indisponível'));

        const investigationEngine: any = {
            evaluate: vi.fn().mockReturnValue(null),
            hasSessionSummary: vi.fn().mockReturnValue(false),
            extractSessionSummary: vi.fn().mockReturnValue(null),
            stripSessionSummary: vi.fn((text: string) => text),
        };

        const orchestrator = new AgentOrchestrator(harness, undefined, investigationEngine);
        const context = new ChatContext('thread-2', 'ws-1');

        const result = await orchestrator.resolve({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-2',
            userMessage: 'Como configurar o Slack?',
            context,
            llmProvider,
            mcpClient,
        });

        expect(mcpClient.listTools).toHaveBeenCalledWith(undefined);
        expect(harness.run).toHaveBeenCalledWith(
            expect.objectContaining({
                agent: expect.objectContaining({
                    id: 'support-default',
                    tools: [],
                }),
            })
        );
        expect(result.responseText).toBe('Diagnóstico concluído.');
        expect(result.hadSummary).toBe(false);
        expect(result.extractedSummary).toBeNull();
        expect(result.playbookIds).toBeUndefined();
    });

    it('deve propagar correlationId e runId explícitos para MemoryContextCoordinator e AgentHarness', async () => {
        const { harness, llmProvider, mcpClient } = makeMocks();
        const assembledCtx = new ChatContext('thread-corr', 'ws-1');
        const memoryCoordinator: any = {
            prepareContext: vi.fn().mockResolvedValue({
                assembledContext: assembledCtx,
                memoriesInjected: 0,
                contextUtilization: 0,
            }),
            persistTurnMemory: vi.fn().mockResolvedValue(undefined),
        };

        const orchestrator = new AgentOrchestrator(harness, memoryCoordinator);
        const result = await orchestrator.resolve({
            correlationId: 'corr-xyz-123',
            runId: 'run-xyz-456',
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-corr',
            userMessage: 'Testar correlação',
            context: new ChatContext('thread-corr', 'ws-1'),
            llmProvider,
            mcpClient,
        });

        expect(result.correlationId).toBe('corr-xyz-123');
        expect(memoryCoordinator.prepareContext).toHaveBeenCalledWith(
            expect.objectContaining({ correlationId: 'corr-xyz-123' })
        );
        expect(harness.run).toHaveBeenCalledWith(
            expect.objectContaining({
                correlationId: 'corr-xyz-123',
                runId: 'run-xyz-456',
            })
        );
    });

    it('deve registrar evidências no EvidenceLedger apenas de tool calls bem-sucedidas sem acoplar o AgentHarness', async () => {
        const harness: IAgentHarness = {
            run: vi.fn().mockResolvedValue({
                runId: 'run-ev-1',
                correlationId: 'corr-ev-1',
                response: 'Análise concluída.',
                iterations: 2,
                toolCalls: [
                    {
                        callId: 'c1',
                        iteration: 1,
                        toolName: 'loki_query_logs',
                        result: { message: 'HTTP 500 detected' },
                    },
                    {
                        callId: 'c2',
                        iteration: 2,
                        toolName: 'prometheus_query',
                        result: { error: 'Timeout' },
                        error: 'Timeout',
                    },
                ],
                status: 'completed',
                durationMs: 30,
            } satisfies AgentRunResult),
        };

        const ledger = new EvidenceLedger();
        const orchestrator = new AgentOrchestrator(harness);

        await orchestrator.resolve({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-ev',
            userMessage: 'Investigar erro 500',
            context: new ChatContext('thread-ev', 'ws-1'),
            llmProvider: { generateResponse: vi.fn() },
            mcpClient: {
                connect: vi.fn(),
                isConnected: vi.fn().mockReturnValue(true),
                listTools: vi.fn().mockResolvedValue({ tools: [] }),
                executeTool: vi.fn(),
                close: vi.fn(),
            },
            evidenceLedger: ledger,
        });

        expect(ledger.getLogs()).toHaveLength(1);
        expect(ledger.getMetrics()).toHaveLength(0);
        const harnessArg = vi.mocked(harness.run).mock.calls[0][0] as any;
        expect(harnessArg.evidenceLedger).toBeUndefined();
    });
});
