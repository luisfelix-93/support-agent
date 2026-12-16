import type { FunctionTool, ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses.js';
import type { LLMResponse } from '../../domain/ports/ILLMProvider.js';
import { ToolCall } from '../../domain/ToolCall.js';
import {
    parseToolArguments,
    type CopilotEndpointType,
    type CopilotExecutionParams,
    type ICopilotExecutionStrategy,
} from './CopilotExecutionStrategy.js';

function extractMessageText(output: unknown): string {
    if (!Array.isArray(output)) {
        return '';
    }

    const parts: string[] = [];
    for (const item of output) {
        if (item?.type !== 'message' || !Array.isArray(item.content)) {
            continue;
        }
        for (const part of item.content) {
            if (part?.type === 'output_text' && typeof part.text === 'string') {
                parts.push(part.text);
            }
        }
    }
    return parts.join('');
}

export class CopilotResponsesStrategy implements ICopilotExecutionStrategy {
    public readonly endpoint: CopilotEndpointType = '/responses';

    async execute({ client, model, context, tools }: CopilotExecutionParams): Promise<LLMResponse> {
        const systemInstructions: string[] = [];
        const input: Array<{ role: 'user' | 'assistant'; content: string }> = [];

        for (const msg of context.messages) {
            if (msg.role === 'system') {
                if (msg.content.trim().length > 0) {
                    systemInstructions.push(msg.content);
                }
                continue;
            }
            if (msg.role === 'user' || msg.role === 'assistant') {
                input.push({ role: msg.role, content: msg.content });
            }
        }

        const instructions = systemInstructions.join('\n\n');

        const responsesTools: FunctionTool[] | undefined =
            tools && tools.length > 0
                ? tools.map((t) => ({
                      type: 'function' as const,
                      name: t.name,
                      description: t.description || '',
                      parameters: t.inputSchema || { type: 'object', properties: {} },
                      strict: false,
                  }))
                : undefined;

        const params: ResponseCreateParamsNonStreaming = {
            model,
            input,
            ...(instructions.length > 0 ? { instructions } : {}),
            ...(responsesTools ? { tools: responsesTools } : {}),
        };

        const response = await client.responses.create(params);

        if (response.error) {
            throw new Error(response.error.message || 'GitHub Copilot Responses API returned an error');
        }

        const usage = response.usage
            ? {
                  inputTokens: response.usage.input_tokens,
                  outputTokens: response.usage.output_tokens,
                  totalTokens: response.usage.total_tokens,
              }
            : undefined;

        if (Array.isArray(response.output)) {
            const functionCall = response.output.find((item) => item?.type === 'function_call');
            if (functionCall && functionCall.type === 'function_call') {
                const args = parseToolArguments(functionCall.arguments);
                return {
                    type: 'tool_call',
                    tool: new ToolCall(functionCall.name, args),
                    ...(usage ? { usage } : {}),
                };
            }
        }

        if (!Array.isArray(response.output) && typeof response.output_text !== 'string') {
            throw new Error('No response output returned from GitHub Copilot Responses API');
        }

        const text =
            typeof response.output_text === 'string' && response.output_text.length > 0
                ? response.output_text
                : extractMessageText(response.output);

        return {
            type: 'text',
            content: text,
            ...(usage ? { usage } : {}),
        };
    }
}
