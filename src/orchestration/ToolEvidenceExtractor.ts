import type { ToolCallRecord } from "../domain/AgentRun.js";
import type { EvidenceLedger } from "../domain/workflows/EvidenceLedger.js";

function summarizeResult(result: unknown, maxLength = 300): string {
    let text: string;
    if (typeof result === 'string') {
        text = result;
    } else {
        try {
            text = JSON.stringify(result);
        } catch {
            text = String(result);
        }
    }
    return text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;
}

function isFailedOrBlockedResult(record: ToolCallRecord): boolean {
    if (record.error) {
        return true;
    }
    if (record.result === undefined || record.result === null) {
        return true;
    }
    if (typeof record.result === 'object' && !Array.isArray(record.result)) {
        const obj = record.result as Record<string, unknown>;
        if (obj.blocked === true || obj.isError === true) {
            return true;
        }
        if (typeof obj.error === 'string' && obj.error.trim() !== '') {
            return true;
        }
    }
    return false;
}

function stripNamespacePrefix(toolName: string): string {
    const idx = toolName.indexOf('__');
    return idx > 0 ? toolName.slice(idx + 2) : toolName;
}

export class ToolEvidenceExtractor {
    extractToLedger(toolCalls: readonly ToolCallRecord[], ledger: EvidenceLedger): number {
        let addedCount = 0;

        for (const tc of toolCalls) {
            if (isFailedOrBlockedResult(tc)) {
                continue;
            }

            const baseName = stripNamespacePrefix(tc.toolName).toLowerCase();
            const summary = summarizeResult(tc.result);
            const args = tc.args ?? {};

            if (baseName.includes('log') || baseName.includes('loki')) {
                ledger.addLog({
                    source: tc.toolName,
                    message: summary,
                });
                addedCount++;
                continue;
            }

            if (
                (baseName.includes('metric') || baseName.includes('prometheus')) &&
                !['db', 'postgres', 'sql', 'slow_quer', 'connection_pool'].some(keyword => baseName.includes(keyword))
            ) {
                const query = typeof args.query === 'string' ? args.query : tc.toolName;
                ledger.addMetric({
                    query,
                    value: summary,
                });
                addedCount++;
                continue;
            }

            if (baseName.includes('trace') || baseName.includes('tempo')) {
                const traceId = typeof args.traceId === 'string'
                    ? args.traceId
                    : (typeof args.trace_id === 'string' ? args.trace_id : tc.callId ?? tc.toolName);
                ledger.addTrace({
                    traceId,
                    operationName: tc.toolName,
                    durationMs: tc.durationMs ?? 0,
                });
                addedCount++;
                continue;
            }

            if (
                baseName.includes('db') ||
                baseName.includes('postgres') ||
                baseName.includes('sql') ||
                baseName.includes('slow_quer')
            ) {
                const metricOrQuery = typeof args.query === 'string'
                    ? args.query
                    : (typeof args.table_name === 'string' ? `${tc.toolName}:${args.table_name}` : tc.toolName);
                ledger.addDatabase({
                    metricOrQuery,
                    value: summary,
                    slowQuery: baseName.includes('slow_quer'),
                });
                addedCount++;
                continue;
            }

            if (
                baseName.includes('pod') ||
                baseName.includes('k8s') ||
                baseName.includes('cluster') ||
                baseName.includes('event') ||
                baseName.includes('deployment') ||
                baseName.includes('node')
            ) {
                const component = typeof args.pod_name === 'string'
                    ? args.pod_name
                    : (typeof args.pod === 'string'
                        ? args.pod
                        : (typeof args.deployment === 'string' ? args.deployment : tc.toolName));
                ledger.addInfrastructure({
                    component,
                    status: summary,
                });
                addedCount++;
            }
        }

        return addedCount;
    }
}
