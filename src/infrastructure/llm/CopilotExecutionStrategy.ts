import type OpenAI from 'openai';
import type { ChatContext } from '../../domain/ChatContext.js';
import type { LLMResponse } from '../../domain/ports/ILLMProvider.js';

export type CopilotEndpointType = '/chat/completions' | '/responses';

export interface CopilotExecutionParams {
    client: OpenAI;
    model: string;
    context: ChatContext;
    tools?: any[];
}

export interface ICopilotExecutionStrategy {
    readonly endpoint: CopilotEndpointType;
    execute(params: CopilotExecutionParams): Promise<LLMResponse>;
}

const FORBIDDEN_ARG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeToolArgumentValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(sanitizeToolArgumentValue);
    }
    if (typeof value === 'object' && value !== null) {
        const clean: Record<string, unknown> = {};
        for (const [key, entry] of Object.entries(value)) {
            if (FORBIDDEN_ARG_KEYS.has(key)) {
                continue;
            }
            clean[key] = sanitizeToolArgumentValue(entry);
        }
        return clean;
    }
    return value;
}

/** Parses JSON tool-call arguments string into a sanitized plain object, rejecting malformed JSON. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
    if (typeof raw !== 'string' || raw.trim() === '') {
        return {};
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('Invalid JSON arguments returned for tool call.');
    }

    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        return sanitizeToolArgumentValue(parsed) as Record<string, unknown>;
    }

    return {};
}
