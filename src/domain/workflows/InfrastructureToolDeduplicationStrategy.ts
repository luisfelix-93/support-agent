import type { IToolDeduplicationStrategy, ToolCallDescriptor } from "../ports/IToolDeduplicationStrategy.js";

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

const TARGET_RESOURCE_KEYS = [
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

const IGNORED_COSMETIC_KEYS = new Set([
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

export function getInfrastructureToolTargetKey(toolCall: ToolCallDescriptor): string {
    const name = toolCall.name || '';
    const params = toolCall.parameters ?? {};

    for (const key of TARGET_RESOURCE_KEYS) {
        if (params[key] !== undefined && params[key] !== null && String(params[key]).trim() !== '') {
            const normalizedVal = String(params[key]).trim().toLowerCase().replace(/\s+/g, ' ');
            return `${name}:${key}=${normalizedVal}`;
        }
    }

    const filteredParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
        if (!IGNORED_COSMETIC_KEYS.has(k)) {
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

    return name;
}

export class InfrastructureToolDeduplicationStrategy implements IToolDeduplicationStrategy {
    getTargetKey(toolCall: ToolCallDescriptor): string {
        return getInfrastructureToolTargetKey(toolCall);
    }
}
