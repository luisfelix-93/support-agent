import { describe, it, expect, vi, beforeEach } from 'vitest';
import type OpenAI from 'openai';
import { CopilotChatCompletionsStrategy } from './CopilotChatCompletionsStrategy.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';

describe('CopilotChatCompletionsStrategy', () => {
    let strategy: CopilotChatCompletionsStrategy;
    let mockChatCreate: ReturnType<typeof vi.fn>;
    let mockClient: OpenAI;

    beforeEach(() => {
        strategy = new CopilotChatCompletionsStrategy();
        mockChatCreate = vi.fn();
        mockClient = {
            chat: {
                completions: {
                    create: mockChatCreate,
                },
            },
        } as unknown as OpenAI;
    });

    it('deve expor endpoint /chat/completions', () => {
        expect(strategy.endpoint).toBe('/chat/completions');
    });

    it('deve retornar resposta de texto com usage mapeado corretamente', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [{ message: { content: 'Resposta gerada' } }],
            usage: {
                prompt_tokens: 120,
                completion_tokens: 45,
                total_tokens: 165,
            },
        });
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('m-1', 'system', 'Seja objetivo'),
            new Message('m-2', 'user', 'Explique o erro'),
        ]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-4o',
            context,
        });

        expect(mockChatCreate).toHaveBeenCalledWith({
            model: 'gpt-4o',
            messages: [
                { role: 'system', content: 'Seja objetivo' },
                { role: 'user', content: 'Explique o erro' },
            ],
            tools: undefined,
        });
        expect(result).toEqual({
            type: 'text',
            content: 'Resposta gerada',
            usage: {
                inputTokens: 120,
                outputTokens: 45,
                totalTokens: 165,
            },
        });
    });

    it('deve retornar tool_call com usage e mapear tools para o formato OpenAI', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                id: 'call_1',
                                type: 'function',
                                function: {
                                    name: 'get_logs',
                                    arguments: JSON.stringify({ service: 'payments', limit: 10 }),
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
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Buscar logs')]);
        const tools = [
            {
                name: 'get_logs',
                description: 'Busca logs do serviço',
                inputSchema: { type: 'object', properties: { service: { type: 'string' } } },
            },
        ];

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-4o',
            context,
            tools,
        });

        expect(mockChatCreate).toHaveBeenCalledWith({
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'Buscar logs' }],
            tools: [
                {
                    type: 'function',
                    function: {
                        name: 'get_logs',
                        description: 'Busca logs do serviço',
                        parameters: { type: 'object', properties: { service: { type: 'string' } } },
                    },
                },
            ],
        });
        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.name).toBe('get_logs');
            expect(result.tool.parameters).toEqual({ service: 'payments', limit: 10 });
            expect(result.usage).toEqual({
                inputTokens: 80,
                outputTokens: 20,
                totalTokens: 100,
            });
        }
    });

    it.each<string>(['', '   '])('deve retornar {} quando argumentos da tool forem vazios ou espaços (%j)', async (rawArgs) => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                id: 'call_empty',
                                type: 'function',
                                function: {
                                    name: 'ping',
                                    arguments: rawArgs,
                                },
                            },
                        ],
                    },
                },
            ],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Ping')]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-4o',
            context,
        });

        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.name).toBe('ping');
            expect(result.tool.parameters).toEqual({});
        }
    });

    it('deve lançar erro quando argumentos da tool contiverem JSON inválido', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                id: 'call_bad',
                                type: 'function',
                                function: {
                                    name: 'get_logs',
                                    arguments: '{invalid-json',
                                },
                            },
                        ],
                    },
                },
            ],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Buscar logs')]);

        await expect(
            strategy.execute({
                client: mockClient,
                model: 'gpt-4o',
                context,
            })
        ).rejects.toThrow('Invalid JSON arguments returned for tool call.');
    });

    it('deve mapear role system para user em modelos deepseek', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [{ message: { content: 'Ok' } }],
        });
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('m-1', 'system', 'Instrução de sistema'),
            new Message('m-2', 'user', 'Pergunta'),
        ]);

        await strategy.execute({
            client: mockClient,
            model: 'deepseek-r1',
            context,
        });

        expect(mockChatCreate).toHaveBeenCalledWith({
            model: 'deepseek-r1',
            messages: [
                { role: 'user', content: 'Instrução de sistema' },
                { role: 'user', content: 'Pergunta' },
            ],
            tools: undefined,
        });
    });

    it('deve sanitizar chaves perigosas (__proto__, constructor, prototype) nos argumentos da tool', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [
                {
                    message: {
                        tool_calls: [
                            {
                                id: 'call_proto',
                                type: 'function',
                                function: {
                                    name: 'get_logs',
                                    arguments:
                                        '{"service":"checkout","__proto__":{"polluted":true},"nested":{"constructor":{"bad":1},"limit":5}}',
                                },
                            },
                        ],
                    },
                },
            ],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Buscar logs')]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-4o',
            context,
        });

        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.parameters).toEqual({
                service: 'checkout',
                nested: { limit: 5 },
            });
            expect(Object.prototype.hasOwnProperty.call(result.tool.parameters, '__proto__')).toBe(false);
        }
    });

    it('deve lançar erro quando choices[0] estiver ausente', async () => {
        mockChatCreate.mockResolvedValueOnce({
            choices: [],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(
            strategy.execute({
                client: mockClient,
                model: 'gpt-4o',
                context,
            })
        ).rejects.toThrow('No response choices returned from GitHub Copilot API');
    });
});
