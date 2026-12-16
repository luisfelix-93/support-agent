import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CopilotAdapter } from './CopilotAdapter.js';
import type { ICopilotTokenProvider } from './CopilotTokenService.js';
import type { ICopilotModelCatalog } from './CopilotModelCatalogService.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';

const { mockChatCreate, mockResponsesCreate, openAIConstructorArgs } = vi.hoisted(() => ({
    mockChatCreate: vi.fn(),
    mockResponsesCreate: vi.fn(),
    openAIConstructorArgs: [] as Array<Record<string, unknown>>,
}));

vi.mock('openai', () => ({
    default: vi.fn().mockImplementation(function (config: Record<string, unknown>) {
        openAIConstructorArgs.push(config);
        return {
            chat: {
                completions: {
                    create: mockChatCreate,
                },
            },
            responses: {
                create: mockResponsesCreate,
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

        mockChatCreate.mockResolvedValueOnce({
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
        expect(mockChatCreate).toHaveBeenCalledWith({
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

        mockChatCreate.mockResolvedValueOnce({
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
        mockChatCreate
            .mockRejectedValueOnce(unauthorizedError)
            .mockResolvedValueOnce({
                choices: [{ message: { content: 'Sucesso após retry' } }],
            });

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);
        const result = await adapter.generateResponse(context);

        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledTimes(1);
        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledWith('ws-1');
        expect(tokenServiceMock.getCopilotToken).toHaveBeenCalledTimes(2);
        expect(mockChatCreate).toHaveBeenCalledTimes(2);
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
        mockChatCreate.mockRejectedValue(unauthorizedError);

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(adapter.generateResponse(context)).rejects.toThrow('Still unauthorized');
        expect(tokenServiceMock.invalidateToken).toHaveBeenCalledTimes(1);
        expect(mockChatCreate).toHaveBeenCalledTimes(2);
    });

    it('não deve invalidar token nem fazer retry para erros diferentes de 401', async () => {
        const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

        const serverError = Object.assign(new Error('Rate limit'), { status: 429 });
        mockChatCreate.mockRejectedValueOnce(serverError);

        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(adapter.generateResponse(context)).rejects.toThrow('Rate limit');
        expect(tokenServiceMock.invalidateToken).not.toHaveBeenCalled();
        expect(mockChatCreate).toHaveBeenCalledTimes(1);
    });

    it.each<['assistant' | 'system']>([['assistant'], ['system']])(
        'deve enviar X-Initiator "agent" quando a última mensagem tiver role "%s"',
        async (lastRole) => {
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);

            mockChatCreate.mockResolvedValueOnce({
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

    describe('Protocol Routing & Fallback', () => {
        function createModelCatalogMock(
            getModelByIdImpl?: ICopilotModelCatalog['getModelById']
        ): ICopilotModelCatalog {
            return {
                listModels: vi.fn().mockResolvedValue([]),
                getModelById: vi.fn(getModelByIdImpl ?? (async () => null)),
                invalidateCache: vi.fn().mockResolvedValue(undefined),
            };
        }

        it('deve rotear diretamente para /responses quando supportedEndpoints incluir apenas /responses', async () => {
            const modelCatalog = createModelCatalogMock(async () => ({
                id: 'gpt-5-codex',
                name: 'GPT-5 Codex',
                supportedEndpoints: ['/responses'],
            }));
            const adapter = new CopilotAdapter('ws-1', 'gpt-5-codex', tokenServiceMock, modelCatalog);
            mockResponsesCreate.mockResolvedValueOnce({
                output_text: 'Resposta via Responses API',
                usage: {
                    input_tokens: 50,
                    output_tokens: 15,
                    total_tokens: 65,
                },
            });
            const context = new ChatContext('thread-1', 'ws-1', [
                new Message('m-1', 'system', 'Seja direto'),
                new Message('m-2', 'user', 'Refatore esta função'),
            ]);

            const result = await adapter.generateResponse(context);

            expect(modelCatalog.getModelById).toHaveBeenCalledWith('ws-1', 'gpt-5-codex');
            expect(mockResponsesCreate).toHaveBeenCalledTimes(1);
            expect(mockChatCreate).not.toHaveBeenCalled();
            expect(result).toEqual({
                type: 'text',
                content: 'Resposta via Responses API',
                usage: {
                    inputTokens: 50,
                    outputTokens: 15,
                    totalTokens: 65,
                },
            });
        });

        it('deve priorizar /chat/completions quando modelo suportar ambos endpoints', async () => {
            const modelCatalog = createModelCatalogMock(async () => ({
                id: 'gpt-4o',
                name: 'GPT-4o',
                supportedEndpoints: ['/chat/completions', '/responses'],
            }));
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock, modelCatalog);
            mockChatCreate.mockResolvedValueOnce({
                choices: [{ message: { content: 'Via Chat Completions' } }],
            });
            const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

            const result = await adapter.generateResponse(context);

            expect(mockChatCreate).toHaveBeenCalledTimes(1);
            expect(mockResponsesCreate).not.toHaveBeenCalled();
            expect(result).toEqual({
                type: 'text',
                content: 'Via Chat Completions',
            });
        });

        it.each<{
            scenario: string;
            createCatalog: () => ICopilotModelCatalog | undefined;
            chatError: Record<string, unknown>;
        }>([
            {
                scenario: 'sem modelCatalog e erro code=unsupported_api_for_model',
                createCatalog: () => undefined,
                chatError: { status: 400, code: 'unsupported_api_for_model' },
            },
            {
                scenario: 'getModelById retorna null e erro error.code=model_not_supported',
                createCatalog: () => createModelCatalogMock(async () => null),
                chatError: { status: 400, error: { code: 'model_not_supported' } },
            },
            {
                scenario: 'supportedEndpoints omitido no catálogo e erro code=unsupported_api_for_model',
                createCatalog: () =>
                    createModelCatalogMock(async () => ({
                        id: 'codex-preview',
                        name: 'Codex Preview',
                    })),
                chatError: { status: 400, code: 'unsupported_api_for_model' },
            },
        ])(
            'deve executar fallback único para /responses quando $scenario',
            async ({ createCatalog, chatError }) => {
                const modelCatalog = createCatalog();
                const adapter = new CopilotAdapter('ws-1', 'codex-preview', tokenServiceMock, modelCatalog);
                mockChatCreate.mockRejectedValueOnce(Object.assign(new Error('Unsupported API'), chatError));
                mockResponsesCreate.mockResolvedValueOnce({
                    output_text: 'Sucesso no fallback',
                });
                const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Ajuda')]);

                const result = await adapter.generateResponse(context);

                expect(mockChatCreate).toHaveBeenCalledTimes(1);
                expect(mockResponsesCreate).toHaveBeenCalledTimes(1);
                expect(result).toEqual({
                    type: 'text',
                    content: 'Sucesso no fallback',
                });
            }
        );

        it("não deve fazer fallback quando modelo possui metadado explícito ['/chat/completions']", async () => {
            const modelCatalog = createModelCatalogMock(async () => ({
                id: 'gpt-4o',
                name: 'GPT-4o',
                supportedEndpoints: ['/chat/completions'],
            }));
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock, modelCatalog);
            const error = Object.assign(new Error('Unsupported API'), {
                status: 400,
                code: 'unsupported_api_for_model',
            });
            mockChatCreate.mockRejectedValueOnce(error);
            const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

            await expect(adapter.generateResponse(context)).rejects.toThrow('Unsupported API');
            expect(mockChatCreate).toHaveBeenCalledTimes(1);
            expect(mockResponsesCreate).not.toHaveBeenCalled();
        });

        it.each<Record<string, unknown>>([
            { status: 429, code: 'unsupported_api_for_model' },
            { status: 500, error: { code: 'model_not_supported' } },
            { status: 400, code: 'invalid_request_error' },
        ])('não deve fazer fallback para erro %j mesmo sem metadado de endpoint', async (errProps) => {
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock);
            mockChatCreate.mockRejectedValueOnce(Object.assign(new Error('Request failed'), errProps));
            const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

            await expect(adapter.generateResponse(context)).rejects.toThrow('Request failed');
            expect(mockChatCreate).toHaveBeenCalledTimes(1);
            expect(mockResponsesCreate).not.toHaveBeenCalled();
        });

        it('deve degradar graciosamente para /chat/completions quando getModelById falhar', async () => {
            const modelCatalog = createModelCatalogMock(async () => {
                throw new Error('Redis timeout');
            });
            const adapter = new CopilotAdapter('ws-1', 'gpt-4o', tokenServiceMock, modelCatalog);
            mockChatCreate.mockResolvedValueOnce({
                choices: [{ message: { content: 'Fallback resiliente' } }],
            });
            const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

            const result = await adapter.generateResponse(context);

            expect(mockChatCreate).toHaveBeenCalledTimes(1);
            expect(mockResponsesCreate).not.toHaveBeenCalled();
            expect(result).toEqual({
                type: 'text',
                content: 'Fallback resiliente',
            });
        });

        it('deve executar retry 401 quando roteado para /responses', async () => {
            const modelCatalog = createModelCatalogMock(async () => ({
                id: 'gpt-5-codex',
                name: 'GPT-5 Codex',
                supportedEndpoints: ['/responses'],
            }));
            const adapter = new CopilotAdapter('ws-1', 'gpt-5-codex', tokenServiceMock, modelCatalog);
            vi.mocked(tokenServiceMock.getCopilotToken)
                .mockResolvedValueOnce({
                    token: 'expired-token',
                    apiEndpoint: 'https://api.githubcopilot.com',
                    expiresAt: 1000,
                })
                .mockResolvedValueOnce({
                    token: 'renewed-token',
                    apiEndpoint: 'https://api.githubcopilot.com',
                    expiresAt: 2000,
                });
            mockResponsesCreate
                .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401 }))
                .mockResolvedValueOnce({ output_text: 'Sucesso após 401 em /responses' });
            const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

            const result = await adapter.generateResponse(context);

            expect(tokenServiceMock.invalidateToken).toHaveBeenCalledTimes(1);
            expect(tokenServiceMock.invalidateToken).toHaveBeenCalledWith('ws-1');
            expect(mockResponsesCreate).toHaveBeenCalledTimes(2);
            expect(mockChatCreate).not.toHaveBeenCalled();
            expect(result).toEqual({
                type: 'text',
                content: 'Sucesso após 401 em /responses',
            });
        });
    });
});
