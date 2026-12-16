import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CopilotAdapter } from './CopilotAdapter.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';

const { mockCreate, openAIConstructorArgs } = vi.hoisted(() => ({
    mockCreate: vi.fn(),
    openAIConstructorArgs: [] as Array<Record<string, unknown>>,
}));

vi.mock('openai', () => ({
    default: vi.fn().mockImplementation(function (config: Record<string, unknown>) {
        openAIConstructorArgs.push(config);
        return {
            chat: {
                completions: {
                    create: mockCreate,
                },
            },
        };
    }),
}));

describe('CopilotAdapter', () => {
    let tokenServiceMock: ICopilotTokenProvider;

    beforeEach(() => {
        vi.clearAllMocks();
        openAIConstructorArgs.length = 0;

        tokenServiceMock = {
            getCopilotToken: vi.fn().mockResolvedValue({
                token: 'copilot-session-token-1',
                apiEndpoint: 'https://api.githubcopilot.com',
                expiresAt: 9999999999,
            }),
            invalidateToken: vi.fn().mockResolvedValue(undefined),
        };
    });

    it('deve configurar cliente OpenAI com endpoint e headers do Copilot e retornar resposta de texto com usage', async () => {
        const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

        mockCreate.mockResolvedValueOnce({
            choices: [{ message: { content: 'Resposta via Copilot' } }],
            usage: {
                prompt_tokens: 100,
                completion_tokens: 50,
                total_tokens: 150,
            },
        });

        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('m-1', 'system', 'Seja objetivo'),
            new Message('m-2', 'user', 'Analise o erro'),
        ]);

        const result = await adapter.generateResponse(context, [
            {
                name: 'get_logs',
                description: 'Busca logs',
                inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
            },
        ]);

        expect(adapter.providerName).toBe('github-copilot');
        expect(adapter.modelName).toBe('gpt-4o');
        expect(openAIConstructorArgs[0]).toEqual({
            apiKey: 'copilot-session-token-1',
            baseURL: 'https://api.githubcopilot.com',
            defaultHeaders: {
                'Copilot-Integration-Id': 'vscode-chat',
                'Editor-Version': 'vscode/1.106.3',
                'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                'Openai-Intent': 'conversation-panel',
                'X-Initiator': 'user',
            },
        });
        expect(mockCreate).toHaveBeenCalledWith({
            model: 'gpt-4o',
            messages: [
                { role: 'system', content: 'Seja objetivo' },
                { role: 'user', content: 'Analise o erro' },
            ],
            tools: [
                {
                    type: 'function',
                    function: {
                        name: 'get_logs',
                        description: 'Busca logs',
                        parameters: { type: 'object', properties: { query: { type: 'string' } } },
                    },
                },
            ],
        });
        expect(result).toEqual({
            type: 'text',
            content: 'Resposta via Copilot',
            usage: {
                inputTokens: 100,
                outputTokens: 50,
                totalTokens: 150,
            },
        });
    });

    it('deve retornar tool_call com usage quando Copilot solicitar execução de ferramenta', async () => {
        const adapter = new CopilotAdapter('ws-1', 'claude-3.5-sonnet', tokenServiceMock);

        mockCreate.mockResolvedValueOnce({
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                id: 'call_123',
                                type: 'function',
                                function: {
                                    name: 'query_metrics',
                                    arguments: JSON.stringify({ service: 'checkout' }),
                                },
                            },
                        ],
                    },
                },
            ],
            usage: {
                prompt_tokens: 80,
                completion_tokens: 20,
                total_tokens: 100,
            },
        });

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Checar métricas')]);
        const result = await adapter.generateResponse(context);

        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.name).toBe('query_metrics');
            expect(result.tool.parameters).toEqual({ service: 'checkout' });
            expect(result.usage).toEqual({
                inputTokens: 80,
                outputTokens: 20,
                totalTokens: 100,
            });
        }
    });

    it('deve invalidar cache e executar exatamente 1 retry ao receber status 401', async () => {
        const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

        vi.mocked(tokenServiceMock.getCopilotToken)
            .mockResolvedValueOnce({
                token: 'expired-token',
                apiEndpoint: 'https://api.githubcopilot.com',
                expiresAt: 1000,
            })
            .mockResolvedValueOnce({
                token: 'renewed-token',
                apiEndpoint: 'https://api.individual.githubcopilot.com',
                expiresAt: 2000,
            });

        const unauthorizedError = Object.assign(new Error('Unauthorized'), { status: 401 });
        mockCreate
            .mockRejectedValueOnce(unauthorizedError)
            .mockResolvedValueOnce({
                choices: [{ message: { content: 'Sucesso após retry' } }],
            });

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);
        const result = await adapter.generateResponse(context);

        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledTimes(1);
        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledWith('ws-1');
        expect(tokenServiceMock.getCopilotToken).toHaveBeenCalledTimes(2);
        expect(mockCreate).toHaveBeenCalledTimes(2);
        expect(openAIConstructorArgs[1]).toEqual(
            expect.objectContaining({
                apiKey: 'renewed-token',
                baseURL: 'https://api.individual.githubcopilot.com',
            })
        );
        expect(result).toEqual({
            type: 'text',
            content: 'Sucesso após retry',
        });
    });

    it('não deve fazer mais de 1 retry se o segundo attempt também retornar 401', async () => {
        const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

        const unauthorizedError = Object.assign(new Error('Still unauthorized'), { status: 401 });
        mockCreate.mockRejectedValue(unauthorizedError);

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(adapter.generateResponse(context)).rejects.toThrow('Still unauthorized');
        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledTimes(1);
        expect(mockCreate).toHaveBeenCalledTimes(2);
    });

    it('não deve invalidar token nem fazer retry para erros diferentes de 401', async () => {
        const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

        const serverError = Object.assign(new Error('Rate limit'), { status: 429 });
        mockCreate.mockRejectedValueOnce(serverError);

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(adapter.generateResponse(context)).rejects.toThrow('Rate limit');
        expect(tokenServiceMock.invalidateToken).not.toHaveBeenCalled();
        expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it.each<['assistant' | 'system']>([['assistant'], ['system']])(
        'deve enviar X-Initiator "agent" quando a última mensagem tiver role "%s"',
        async (lastRole) => {
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

            mockCreate.mockResolvedValueOnce({
                choices: [{ message: { content: 'Continuação do agente' } }],
            });

            const context = new ChatContext('thread-1', 'ws-1', [
                new Message('m-1', 'user', 'Inicie a análise'),
                new Message('m-2', lastRole, 'Contexto adicional do sistema/assistente'),
            ]);

            await adapter.generateResponse(context);

            expect(openAIConstructorArgs[0]).toEqual({
                apiKey: 'copilot-session-token-1',
                baseURL: 'https://api.githubcopilot.com',
                defaultHeaders: {
                    'Copilot-Integration-Id': 'vscode-chat',
                    'Editor-Version': 'vscode/1.106.3',
                    'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                    'Openai-Intent': 'conversation-panel',
                    'X-Initiator': 'agent',
                },
            });
        }
    );
});
