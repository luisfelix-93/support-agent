import type { IToolDeduplicationStrategy, ToolCallDescriptor } from "../domain/ports/IToolDeduplicationStrategy.js";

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

export function normalizeToolCallSignature(toolCall: ToolCallDescriptor): string {
    const name = toolCall.name || '';
    const params = toolCall.parameters ?? {};
    if (Object.keys(params).length === 0) {
        return name;
    }
    try {
        const sortedParams = sortKeysRecursively(params);
        return `${name}:${JSON.stringify(sortedParams)}`;
    } catch {
        return `${name}:${JSON.stringify(params)}`;
    }
}

export class DefaultToolDeduplicationStrategy implements IToolDeduplicationStrategy {
    getTargetKey(toolCall: ToolCallDescriptor): string {
        return normalizeToolCallSignature(toolCall);
    }
}
