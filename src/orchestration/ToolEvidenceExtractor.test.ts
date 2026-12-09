import { describe, it, expect } from 'vitest';
import { ToolEvidenceExtractor } from './ToolEvidenceExtractor.js';
import { EvidenceLedger } from '../domain/workflows/EvidenceLedger.js';
import type { ToolCallRecord } from '../domain/AgentRun.js';

describe('ToolEvidenceExtractor', () => {
    const extractor = new ToolEvidenceExtractor();

    it('deve classificar e registrar evidências de logs, métricas, traces, banco e infraestrutura incluindo nomes namespaced', () => {
        const ledger = new EvidenceLedger();
        const toolCalls: ToolCallRecord[] = [
            {
                callId: 'c1',
                iteration: 1,
                toolName: 'observability__query_logs',
                args: { service: 'checkout' },
                result: { lines: ['ERROR 502 Bad Gateway'] },
                durationMs: 25,
            },
            {
                callId: 'c2',
                iteration: 2,
                toolName: 'prometheus_query',
                args: { query: 'rate(http_requests_5xx[5m])' },
                result: { value: 0.14 },
                durationMs: 18,
            },
            {
                callId: 'c3',
                iteration: 3,
                toolName: 'tempo_query_trace',
                args: { traceId: 'trace-abc-99' },
                result: { rootSpan: 'POST /checkout' },
                durationMs: 42,
            },
            {
                callId: 'c4',
                iteration: 4,
                toolName: 'query_slow_queries',
                args: { query: 'SELECT * FROM orders' },
                result: { rows: 12 },
                durationMs: 31,
            },
            {
                callId: 'c5',
                iteration: 5,
                toolName: 'k8s__get_pods',
                args: { pod: 'payment-svc-0' },
                result: { phase: 'CrashLoopBackOff' },
                durationMs: 15,
            },
        ];

        const count = extractor.extractToLedger(toolCalls, ledger);

        expect(count).toBe(5);
        expect(ledger.getLogs()).toHaveLength(1);
        expect(ledger.getLogs()[0].source).toBe('observability__query_logs');
        expect(ledger.getMetrics()).toHaveLength(1);
        expect(ledger.getMetrics()[0].query).toBe('rate(http_requests_5xx[5m])');
        expect(ledger.getTraces()).toHaveLength(1);
        expect(ledger.getTraces()[0].traceId).toBe('trace-abc-99');
        expect(ledger.getTraces()[0].durationMs).toBe(42);
        expect(ledger.getDatabase()).toHaveLength(1);
        expect(ledger.getDatabase()[0].slowQuery).toBe(true);
        expect(ledger.getInfrastructure()).toHaveLength(1);
        expect(ledger.getInfrastructure()[0].component).toBe('payment-svc-0');
    });

    it('deve ignorar tool calls com erro, resultado nulo ou bloqueadas pela governança', () => {
        const ledger = new EvidenceLedger();
        const toolCalls: ToolCallRecord[] = [
            {
                callId: 'c-err',
                iteration: 1,
                toolName: 'loki_query_logs',
                result: { error: 'Falha na execução da ferramenta: timeout' },
                error: 'timeout',
            },
            {
                callId: 'c-blocked',
                iteration: 2,
                toolName: 'k8s__delete_pod',
                result: { blocked: true, riskLevel: 'FORBIDDEN' },
            },
            {
                callId: 'c-null',
                iteration: 3,
                toolName: 'prometheus_query',
                result: null,
            },
            {
                callId: 'c-ok',
                iteration: 4,
                toolName: 'loki_query_logs',
                result: '200 OK - 15 lines',
            },
        ];

        const count = extractor.extractToLedger(toolCalls, ledger);

        expect(count).toBe(1);
        expect(ledger.getLogs()).toHaveLength(1);
        expect(ledger.getLogs()[0].message).toBe('200 OK - 15 lines');
        expect(ledger.getInfrastructure()).toHaveLength(0);
        expect(ledger.getMetrics()).toHaveLength(0);
    });
});
