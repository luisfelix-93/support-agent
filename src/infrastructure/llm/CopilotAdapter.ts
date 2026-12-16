import OpenAI from 'openai';
import type { ILLMProvider, LLMResponse } from '../../domain/ports/ILLMProvider.js';
import type { ChatContext } from '../../domain/ChatContext.js';
import { ToolCall } from '../../domain/ToolCall.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import { buildCopilotInferenceHeaders, type CopilotInitiator } from './CopilotHeaders.js';

export class CopilotAdapter implements ILLMProvider {
    public readonly providerName = 'github-copilot';
    public readonly modelName: string;

    constructor(
        private readonly workspaceId: string,
        private readonly model: string,
        private readonly tokenService: ICopilotTokenProvider
    ) {
        this.modelName = this.model;
    }

    async generateResponse(context: ChatContext, tools?: any[]): Promise<LLMResponse> {
        const messages = context.messages.map((msg) => ({
            role: msg.role === 'system' && this.model.includes('deepseek') ? 'user' : msg.role,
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

        const lastMessage = context.messages[context.messages.length - 1];
        const initiator: CopilotInitiator =
            lastMessage && lastMessage.role !== 'user' ? 'agent' : 'user';

        const executeCompletion = async () => {
            const { token, apiEndpoint } = await this.tokenService.getCopilotToken(this.workspaceId);
            const client = new OpenAI({
                apiKey: token,
                baseURL: apiEndpoint,
                defaultHeaders: buildCopilotInferenceHeaders({ initiator }),
            });

            return client.chat.completions.create({
                model: this.model,
                messages: messages as any,
                tools: openAITools as any,
            });
        };

        let response;
        try {
            response = await executeCompletion();
        } catch (err) {
            if ((err as { status?: number })?.status === 401) {
                await this.tokenService.invalidateToken(this.workspaceId);
                response = await executeCompletion();
            } else {
                throw err;
            }
        }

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
                const args =
                    typeof toolCall.function.arguments === 'string' &&
                    toolCall.function.arguments.trim() !== ''
                        ? JSON.parse(toolCall.function.arguments)
                        : {};
                const toolResponse: LLMResponse = {
                    type: 'tool_call',
                    tool: new ToolCall(toolCall.function.name, args),
                };
                if (usage) toolResponse.usage = usage;
                return toolResponse;
            }
        }

        const textResponse: LLMResponse = {
            type: 'text',
            content: choice.message.content || '',
        };
        if (usage) textResponse.usage = usage;
        return textResponse;
    }
}
