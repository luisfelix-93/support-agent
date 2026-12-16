import type { LLMResponse } from '../../domain/ports/ILLMProvider.js';
import { ToolCall } from '../../domain/ToolCall.js';
import {
    parseToolArguments,
    type CopilotEndpointType,
    type CopilotExecutionParams,
    type ICopilotExecutionStrategy,
} from './CopilotExecutionStrategy.js';

export class CopilotChatCompletionsStrategy implements ICopilotExecutionStrategy {
    public readonly endpoint: CopilotEndpointType = '/chat/completions';

    async execute({ client, model, context, tools }: CopilotExecutionParams): Promise<LLMResponse> {
        const messages = context.messages.map((msg) => ({
            role: msg.role === 'system' && model.includes('deepseek') ? 'user' : msg.role,
            content: msg.content,
        }));

        const openAITools =
            tools && tools.length > 0
                ? tools.map((t) => ({
                      type: 'function',
                      function: {
                          name: t.name,
                          description: t.description || '',
                          parameters: t.inputSchema || { type: 'object', properties: {} },
                      },
                  }))
                : undefined;

        const response = await client.chat.completions.create({
            model,
            messages: messages as any,
            tools: openAITools as any,
        });

        const choice = response.choices[0];
        if (!choice) {
            throw new Error('No response choices returned from GitHub Copilot API');
        }

        const usage = response.usage
            ? {
                  inputTokens: response.usage.prompt_tokens,
                  outputTokens: response.usage.completion_tokens,
                  totalTokens: response.usage.total_tokens,
              }
            : undefined;

        if (choice.message.tool_calls && choice.message.tool_calls.length > 0) {
            const toolCall = choice.message.tool_calls[0];
            if (toolCall && toolCall.type === 'function') {
                const args = parseToolArguments(toolCall.function.arguments);
                return {
                    type: 'tool_call',
                    tool: new ToolCall(toolCall.function.name, args),
                    ...(usage ? { usage } : {}),
                };
            }
        }

        return {
            type: 'text',
            content: choice.message.content || '',
            ...(usage ? { usage } : {}),
        };
    }
}
