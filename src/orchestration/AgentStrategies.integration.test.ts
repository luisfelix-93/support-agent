import { describe, it, expect, vi } from 'vitest';
import { AgentHarness } from '../harness/AgentHarness.js';
import { AgentOrchestrator } from './AgentOrchestrator.js';
import { PlaybookRegistry } from '../domain/workflows/PlaybookRegistry.js';
import { InvestigationEngine } from '../domain/workflows/InvestigationEngine.js';
import { ApiErrorPlaybook } from '../domain/workflows/playbooks/ApiErrorPlaybook.js';
import { EvidenceLedger } from '../domain/workflows/EvidenceLedger.js';
import { ChatContext } from '../domain/ChatContext.js';
import type { ILLMProvider } from '../domain/ports/ILLMProvider.js';
import type { IMCPClient } from '../domain/ports/IMCPClient.js';

describe('AgentStrategies Integration (Reutilização do mesmo AgentHarness)', () => {
    it('deve executar sre-investigation, incident-triage e session-summarizer reutilizando um único AgentHarness puro', async () => {
        const harness = new AgentHarness();
        const registry = new PlaybookRegistry();
        registry.register(new ApiErrorPlaybook());
        const investigationEngine = new InvestigationEngine(registry);
        const orchestrator = new AgentOrchestrator(harness, undefined, investigationEngine);

        const mcpClient: IMCPClient = {
            connect: vi.fn().mockResolvedValue({}),
            isConnected: vi.fn().mockReturnValue(true),
            listTools: vi.fn().mockResolvedValue({
                tools: [
                    { name: 'loki_query_logs', description: 'Logs' },
                    { name: 'prometheus_query', description: 'Métricas' },
                ],
            }),
            executeTool: vi.fn(async (toolCall) => {
                if (toolCall.name === 'loki_query_logs') {
                    return { lines: ['ERROR 500 payment-api'] };
                }
                return { value: 0.25 };
            }),
            close: vi.fn().mockResolvedValue(undefined),
        };

        // 1. Fluxo SRE Investigation com EvidenceLedger + EvidenceSufficiencyEvaluator
        const sreLlm: ILLMProvider = {
            generateResponse: vi.fn()
                .mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: 'loki_query_logs', parameters: { service: 'payment-api' } } as any,
                })
                .mockResolvedValueOnce({
                    type: 'tool_call',
                    tool: { name: 'prometheus_query', parameters: { query: 'rate(http_5xx[5m])' } } as any,
                })
                .mockResolvedValueOnce({
                    type: 'text',
                    content: 'Erro 500 confirmado nos logs e métricas da payment-api.',
                }),
        };

        const ledger = new EvidenceLedger();
        const sreResult = await orchestrator.resolve({
            tenantId: 'tenant-e2e',
            workspaceId: 'ws-e2e',
            threadId: 'thread-sre',
            userMessage: 'Erro 500 na API de pagamentos',
            context: new ChatContext('thread-sre', 'ws-e2e'),
            llmProvider: sreLlm,
            mcpClient,
            evidenceLedger: ledger,
        });

        expect(sreResult.runResult.status).toBe('completed');
        expect(sreResult.playbookIds).toEqual(['api-error']);
        expect(ledger.getLogs()).toHaveLength(1);
        expect(ledger.getMetrics()).toHaveLength(1);
        expect(sreResult.evidenceSufficiency).toEqual({
            sufficient: true,
            confidence: 'high',
            coveredCategories: ['logs', 'metrics'],
            missingCategories: [],
            totalEvidenceCount: 2,
        });

        // 2. Fluxo especializado incident-triage
        const triageLlm: ILLMProvider = {
            generateResponse: vi.fn().mockResolvedValueOnce({
                type: 'text',
                content: 'SEV2 - Domínio provável: api',
            }),
        };

        const triageResult = await orchestrator.resolve({
            agentId: 'incident-triage',
            tenantId: 'tenant-e2e',
            workspaceId: 'ws-e2e',
            threadId: 'thread-triage',
            userMessage: 'Clientes relatando lentidão intermitente',
            context: new ChatContext('thread-triage', 'ws-e2e'),
            llmProvider: triageLlm,
            mcpClient,
        });

        expect(triageResult.runResult.status).toBe('completed');
        expect(triageResult.runResult.metadata?.specialization).toBe('incident-triage');
        const triageCtx = vi.mocked(triageLlm.generateResponse).mock.calls[0][0] as ChatContext;
        expect(triageCtx.messages[0].content).toContain('TRIAGEM DE INCIDENTES');
        expect(vi.mocked(triageLlm.generateResponse).mock.calls[0][1]).toHaveLength(2);

        // 3. Fluxo especializado session-summarizer (tools obrigatoriamente vazias [])
        const summarizerLlm: ILLMProvider = {
            generateResponse: vi.fn().mockResolvedValueOnce({
                type: 'text',
                content: 'Resumo consolidado da sessão.',
            }),
        };

        const summaryResult = await orchestrator.resolve({
            agentId: 'session-summarizer',
            tenantId: 'tenant-e2e',
            workspaceId: 'ws-e2e',
            threadId: 'thread-summary',
            userMessage: 'Consolidar investigação',
            context: new ChatContext('thread-summary', 'ws-e2e'),
            llmProvider: summarizerLlm,
            mcpClient,
        });

        expect(summaryResult.runResult.status).toBe('completed');
        expect(summaryResult.runResult.metadata?.specialization).toBe('session-summarizer');
        expect(vi.mocked(summarizerLlm.generateResponse).mock.calls[0][1]).toEqual([]);
        const summaryCtx = vi.mocked(summarizerLlm.generateResponse).mock.calls[0][0] as ChatContext;
        expect(summaryCtx.messages[0].content).toContain('SÍNTESE EXECUTIVA DE SESSÃO');
    });
});
