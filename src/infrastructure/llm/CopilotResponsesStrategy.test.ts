import { describe, it, expect, vi, beforeEach } from 'vitest';
import type OpenAI from 'openai';
import { CopilotResponsesStrategy } from './CopilotResponsesStrategy.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';

describe('CopilotResponsesStrategy', () => {
    let strategy: CopilotResponsesStrategy;
    let mockResponsesCreate: ReturnType<typeof vi.fn>;
    let mockClient: OpenAI;

    beforeEach(() => {
        strategy = new CopilotResponsesStrategy();
        mockResponsesCreate = vi.fn();
        mockClient = {
            responses: {
                create: mockResponsesCreate,
            },
        } as unknown as OpenAI;
    });

    it('deve expor endpoint /responses', () => {
        expect(strategy.endpoint).toBe('/responses');
    });

    it('deve consolidar múltiplas mensagens system em instructions e mapear user/assistant em input', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output_text: 'Resposta consolidada',
            usage: {
                input_tokens: 90,
                output_tokens: 30,
                total_tokens: 120,
            },
        });
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('m-1', 'system', 'Primeira instrução'),
            new Message('m-2', 'system', '   '),
            new Message('m-3', 'user', 'Pergunta 1'),
            new Message('m-4', 'assistant', 'Resposta 1'),
            new Message('m-5', 'system', 'Segunda instrução'),
            new Message('m-6', 'user', 'Pergunta 2'),
        ]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
        });

        expect(mockResponsesCreate).toHaveBeenCalledWith({
            model: 'gpt-5-codex',
            instructions: 'Primeira instrução\n\nSegunda instrução',
            input: [
                { role: 'user', content: 'Pergunta 1' },
                { role: 'assistant', content: 'Resposta 1' },
                { role: 'user', content: 'Pergunta 2' },
            ],
        });
        expect(result).toEqual({
            type: 'text',
            content: 'Resposta consolidada',
            usage: {
                inputTokens: 90,
                outputTokens: 30,
                totalTokens: 120,
            },
        });
    });

    it('deve omitir instructions e tools quando ausentes', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output_text: 'Sem extras',
        });
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('m-1', 'user', 'Olá'),
        ]);

        await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
            tools: [],
        });

        const calledParams = mockResponsesCreate.mock.calls[0]?.[0] as Record<string, unknown>;
        expect(calledParams).toEqual({
            model: 'gpt-5-codex',
            input: [{ role: 'user', content: 'Olá' }],
        });
        expect('instructions' in calledParams).toBe(false);
        expect('tools' in calledParams).toBe(false);
    });

    it('deve traduzir tools MCP para o formato flat da Responses API', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output_text: 'Ok',
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Executar')]);
        const tools = [
            {
                name: 'query_metrics',
                description: 'Consulta métricas',
                inputSchema: {
                    type: 'object',
                    properties: { service: { type: 'string' } },
                    required: ['service'],
                },
            },
        ];

        await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
            tools,
        });

        expect(mockResponsesCreate).toHaveBeenCalledWith({
            model: 'gpt-5-codex',
            input: [{ role: 'user', content: 'Executar' }],
            tools: [
                {
                    type: 'function',
                    name: 'query_metrics',
                    description: 'Consulta métricas',
                    parameters: {
                        type: 'object',
                        properties: { service: { type: 'string' } },
                        required: ['service'],
                    },
                    strict: false,
                },
            ],
        });
    });

    it('deve extrair function_call de output com JSON válido e usage', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output: [
                {
                    type: 'function_call',
                    name: 'query_metrics',
                    arguments: JSON.stringify({ service: 'checkout' }),
                },
            ],
            usage: {
                input_tokens: 70,
                output_tokens: 25,
                total_tokens: 95,
            },
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Checar')]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
        });

        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.name).toBe('query_metrics');
            expect(result.tool.parameters).toEqual({ service: 'checkout' });
            expect(result.usage).toEqual({
                inputTokens: 70,
                outputTokens: 25,
                totalTokens: 95,
            });
        }
    });

    it('deve retornar {} quando function_call tiver argumentos vazios', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output: [
                {
                    type: 'function_call',
                    name: 'healthcheck',
                    arguments: '',
                },
            ],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Health')]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
        });

        expect(result.type).toBe('tool_call');
        if (result.type === 'tool_call') {
            expect(result.tool.name).toBe('healthcheck');
            expect(result.tool.parameters).toEqual({});
        }
    });

    it('deve lançar erro quando function_call contiver JSON inválido', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output: [
                {
                    type: 'function_call',
                    name: 'query_metrics',
                    arguments: '{broken-json',
                },
            ],
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Checar')]);

        await expect(
            strategy.execute({
                client: mockClient,
                model: 'gpt-5-codex',
                context,
            })
        ).rejects.toThrow('Invalid JSON arguments returned for tool call.');
    });

    it('deve extrair texto via fallback em output message quando output_text estiver vazio', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            output_text: '',
            output: [
                {
                    type: 'message',
                    content: [
                        { type: 'output_text', text: 'Parte 1 ' },
                        { type: 'output_text', text: 'Parte 2' },
                    ],
                },
            ],
            usage: {
                input_tokens: 40,
                output_tokens: 10,
                total_tokens: 50,
            },
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        const result = await strategy.execute({
            client: mockClient,
            model: 'gpt-5-codex',
            context,
        });

        expect(result).toEqual({
            type: 'text',
            content: 'Parte 1 Parte 2',
            usage: {
                inputTokens: 40,
                outputTokens: 10,
                totalTokens: 50,
            },
        });
    });

    it('deve lançar erro quando response.error estiver presente', async () => {
        mockResponsesCreate.mockResolvedValueOnce({
            error: { message: 'Model execution failed' },
        });
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(
            strategy.execute({
                client: mockClient,
                model: 'gpt-5-codex',
                context,
            })
        ).rejects.toThrow('Model execution failed');
    });

    it('deve lançar erro quando output e output_text estiverem ausentes', async () => {
        mockResponsesCreate.mockResolvedValueOnce({});
        const context = new ChatContext('thread-1', 'ws-1', [new Message('m-1', 'user', 'Olá')]);

        await expect(
            strategy.execute({
                client: mockClient,
                model: 'gpt-5-codex',
                context,
            })
        ).rejects.toThrow('No response output returned from GitHub Copilot Responses API');
    });
});
