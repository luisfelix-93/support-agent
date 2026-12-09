import type { EvidenceLedger } from "./EvidenceLedger.js";

export type EvidenceConfidenceLevel = 'high' | 'medium' | 'low' | 'insufficient';
export type EvidenceCategory = 'logs' | 'metrics' | 'traces' | 'infrastructure' | 'database';

export interface EvidenceSufficiencyReport {
    sufficient: boolean;
    confidence: EvidenceConfidenceLevel;
    coveredCategories: string[];
    missingCategories: string[];
    totalEvidenceCount: number;
    recommendation?: string;
}

const PLAYBOOK_EXPECTED_CATEGORIES: Record<string, readonly EvidenceCategory[]> = {
    'api-error': ['logs', 'metrics'],
    'latency-trace': ['traces', 'metrics'],
    'kubernetes': ['infrastructure', 'logs'],
    'database': ['database', 'metrics'],
};

export class EvidenceSufficiencyEvaluator {
    evaluate(ledger: EvidenceLedger, playbookIds?: string[]): EvidenceSufficiencyReport {
        const logsCount = ledger.getLogs().length;
        const metricsCount = ledger.getMetrics().length;
        const tracesCount = ledger.getTraces().length;
        const infraCount = ledger.getInfrastructure().length;
        const dbCount = ledger.getDatabase().length;

        const totalEvidenceCount = logsCount + metricsCount + tracesCount + infraCount + dbCount;

        const coveredSet = new Set<EvidenceCategory>();
        if (logsCount > 0) coveredSet.add('logs');
        if (metricsCount > 0) coveredSet.add('metrics');
        if (tracesCount > 0) coveredSet.add('traces');
        if (infraCount > 0) coveredSet.add('infrastructure');
        if (dbCount > 0) coveredSet.add('database');

        const coveredCategories = Array.from(coveredSet);

        const expectedSet = new Set<EvidenceCategory>();
        if (playbookIds && playbookIds.length > 0) {
            for (const pbId of playbookIds) {
                const categories = PLAYBOOK_EXPECTED_CATEGORIES[pbId];
                if (categories) {
                    for (const cat of categories) {
                        expectedSet.add(cat);
                    }
                }
            }
        }

        const expectedCategories = Array.from(expectedSet);
        const missingCategories = expectedCategories.filter((cat) => !coveredSet.has(cat));

        if (totalEvidenceCount === 0) {
            return {
                sufficient: false,
                confidence: 'insufficient',
                coveredCategories: [],
                missingCategories,
                totalEvidenceCount: 0,
                recommendation:
                    'Nenhuma evidência técnica coletada até o momento. Colete telemetria pertinente ou adote [HIPÓTESE CONDICIONAL - EVIDÊNCIA INCONCLUSIVA].',
            };
        }

        if (expectedCategories.length > 0) {
            const coveredExpectedCount = expectedCategories.length - missingCategories.length;

            if (missingCategories.length === 0) {
                return {
                    sufficient: true,
                    confidence: 'high',
                    coveredCategories,
                    missingCategories: [],
                    totalEvidenceCount,
                };
            }

            if (coveredExpectedCount > 0) {
                return {
                    sufficient: true,
                    confidence: 'medium',
                    coveredCategories,
                    missingCategories,
                    totalEvidenceCount,
                    recommendation: `Evidências parciais coletadas. Recomenda-se complementar com: ${missingCategories.join(', ')}.`,
                };
            }

            return {
                sufficient: false,
                confidence: 'low',
                coveredCategories,
                missingCategories,
                totalEvidenceCount,
                recommendation: `Nenhuma categoria esperada para os playbooks ativos foi coberta. Consulte: ${missingCategories.join(', ')}.`,
            };
        }

        return {
            sufficient: true,
            confidence: 'medium',
            coveredCategories,
            missingCategories: [],
            totalEvidenceCount,
        };
    }
}
