import { describe, it, expect } from 'vitest';
import { EvidenceLedger } from './EvidenceLedger.js';
import { EvidenceSufficiencyEvaluator } from './EvidenceSufficiencyEvaluator.js';

describe('EvidenceSufficiencyEvaluator', () => {
    const evaluator = new EvidenceSufficiencyEvaluator();

    it('deve retornar insufficient quando o EvidenceLedger estiver vazio', () => {
        const ledger = new EvidenceLedger();
        const report = evaluator.evaluate(ledger, ['api-error']);

        expect(report.sufficient).toBe(false);
        expect(report.confidence).toBe('insufficient');
        expect(report.totalEvidenceCount).toBe(0);
        expect(report.coveredCategories).toEqual([]);
        expect(report.missingCategories).toEqual(['logs', 'metrics']);
        expect(report.recommendation).toContain('Nenhuma evidência');
    });

    it('deve retornar high quando todas as categorias esperadas pelo playbook estiverem cobertas', () => {
        const ledger = new EvidenceLedger();
        ledger.addLog({ message: 'HTTP 500 Internal Server Error', source: 'payment-api' });
        ledger.addMetric({ query: 'rate(http_5xx[5m])', value: 0.12 });

        const report = evaluator.evaluate(ledger, ['api-error']);

        expect(report.sufficient).toBe(true);
        expect(report.confidence).toBe('high');
        expect(report.totalEvidenceCount).toBe(2);
        expect(report.coveredCategories).toEqual(['logs', 'metrics']);
        expect(report.missingCategories).toEqual([]);
        expect(report.recommendation).toBeUndefined();
    });

    it('deve retornar medium quando apenas parte das categorias esperadas estiver coberta', () => {
        const ledger = new EvidenceLedger();
        ledger.addTrace({ traceId: 't-1', operationName: 'GET /orders', durationMs: 3200 });

        const report = evaluator.evaluate(ledger, ['latency-trace']);

        expect(report.sufficient).toBe(true);
        expect(report.confidence).toBe('medium');
        expect(report.coveredCategories).toEqual(['traces']);
        expect(report.missingCategories).toEqual(['metrics']);
        expect(report.recommendation).toContain('metrics');
    });

    it('deve retornar low quando houver evidências mas nenhuma das categorias esperadas pelos playbooks ativos', () => {
        const ledger = new EvidenceLedger();
        ledger.addInfrastructure({ component: 'worker-pod', status: 'Running' });

        const report = evaluator.evaluate(ledger, ['database']);

        expect(report.sufficient).toBe(false);
        expect(report.confidence).toBe('low');
        expect(report.coveredCategories).toEqual(['infrastructure']);
        expect(report.missingCategories).toEqual(['database', 'metrics']);
        expect(report.recommendation).toContain('database, metrics');
    });

    it('deve consolidar categorias esperadas em cenários cross-domain com múltiplos playbooks', () => {
        const ledger = new EvidenceLedger();
        ledger.addLog({ message: 'HikariPool timeout' });
        ledger.addMetric({ query: 'db_connections', value: 100 });
        ledger.addDatabase({ metricOrQuery: 'pg_stat_activity', slowQuery: true });

        const report = evaluator.evaluate(ledger, ['api-error', 'database']);

        expect(report.sufficient).toBe(true);
        expect(report.confidence).toBe('high');
        expect(report.missingCategories).toEqual([]);
        expect(report.totalEvidenceCount).toBe(3);
    });
});
