import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { Role } from '../domain/Role.js';
import { ChatContext } from '../domain/ChatContext.js';
import { Message } from '../domain/Message.js';
import { Tenant } from '../domain/Tenant.js';
import type { IQueueService } from '../domain/ports/IQueueService.js';
import type { IChatRepository } from '../domain/ports/IChatRepository.js';
import type { ISpaceMappingRepository } from '../domain/ports/ISpaceMappingRepository.js';
import type { ITenantRepository } from '../domain/ports/ITenantRepository.js';

const { chatStore, mockQueueService, mockChatRepository } = vi.hoisted(() => {
    const store = new Map<string, ChatContext>();

    const queueService: IQueueService = {
        dispatchMessageProcessing: vi.fn().mockResolvedValue(undefined),
        dispatchMemoryPromotion: vi.fn().mockResolvedValue(undefined),
        dispatchEvaluation: vi.fn().mockResolvedValue(undefined),
    };

    const chatRepository: IChatRepository = {
        findById: vi.fn(async (threadId: string, workspaceId: string) => {
            const key = `${workspaceId}:${threadId}`;
            let ctx = store.get(key);
            if (!ctx) {
                ctx = new ChatContext(threadId, workspaceId, []);
                store.set(key, ctx);
            }
            return ctx;
        }),
        save: vi.fn(async (context: ChatContext) => {
            const key = `${context.workspaceId}:${context.threadID}`;
            store.set(key, context);
        }),
    };

    return {
        chatStore: store,
        mockQueueService: queueService,
        mockChatRepository: chatRepository,
    };
});

vi.mock('../config/container.js', async () => {
    const { WebChatController } = await import('../controllers/WebChatController.js');
    return {
        webChatController: new WebChatController(mockQueueService, mockChatRepository),
    };
});

vi.mock('../usecases/LoginUserUseCase.js', () => ({
    LoginUserUseCase: {
        verify: vi.fn(),
    },
}));

vi.mock('../infrastructure/llm/LLMFactory.js', () => ({
    LLMFactory: {
        create: vi.fn(),
    },
}));

const mockMCPHttpAdapterInstance = {
    isConnected: vi.fn().mockReturnValue(true),
    connect: vi.fn().mockResolvedValue(undefined),
    listTools: vi.fn().mockResolvedValue({ tools: [] }),
    executeTool: vi.fn().mockResolvedValue({ result: 'ok' }),
    close: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../infrastructure/mcp/MCPHttpAdapter.js', () => ({
    MCPHttpAdapter: vi.fn().mockImplementation(function () {
        return mockMCPHttpAdapterInstance;
    }),
}));

import webChatRouter from './webChatRouter.js';
import { LoginUserUseCase } from '../usecases/LoginUserUseCase.js';
import { LLMFactory } from '../infrastructure/llm/LLMFactory.js';
import { ProcessAgentResponseUse } from '../usecases/ProcessAgentResponseUseCase.js';
import { WebChatAdapter } from '../infrastructure/chat/WebChatAdapter.js';
import { AgentHarness } from '../harness/AgentHarness.js';
import { AgentOrchestrator } from '../orchestration/AgentOrchestrator.js';
import { ContextAssembler } from '../harness/ContextAssembler.js';
import { TiktokenAdapter } from '../infrastructure/tokenizer/TiktokenAdapter.js';

describe('webChatRouter (Integration with authMiddleware, tenantGuard & E2E Flow)', () => {
    let app: express.Express;
    let server: Server;
    let baseUrl: string;

    beforeEach(async () => {
        vi.clearAllMocks();
        chatStore.clear();

        app = express();
        app.use(express.json());
        app.use('/api', webChatRouter);

        await new Promise<void>((resolve) => {
            server = app.listen(0, () => {
                const addr = server.address();
                if (addr && typeof addr === 'object') {
                    baseUrl = `http://127.0.0.1:${addr.port}/api`;
                }
                resolve();
            });
        });
    });

    afterEach(async () => {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    describe('Autenticação (401)', () => {
        it('deve retornar 401 sem JWT em POST /api/web-chat/messages', async () => {
            const res = await fetch(`${baseUrl}/web-chat/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ workspaceId: 'ws-100', text: 'Olá agente' }),
            });

            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toContain('Unauthorized');
            expect(mockQueueService.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 401 sem JWT em GET /api/web-chat/:workspaceId/threads/:threadId/messages', async () => {
            const res = await fetch(`${baseUrl}/web-chat/ws-100/threads/web:thread-1/messages`);

            expect(res.status).toBe(401);
            const body = await res.json();
            expect(body.error).toContain('Unauthorized');
            expect(mockChatRepository.findById).not.toHaveBeenCalled();
        });
    });

    describe('Isolamento Multi-tenant / tenantGuard (403)', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'user@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-other'],
            });
        });

        it('deve retornar 403 quando workspaceIds do JWT não incluir workspaceId em POST /api/web-chat/messages', async () => {
            const res = await fetch(`${baseUrl}/web-chat/messages`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ workspaceId: 'ws-100', text: 'Olá agente' }),
            });

            expect(res.status).toBe(403);
            const body = await res.json();
            expect(body.error).toBe('Forbidden: access to this workspace is denied.');
            expect(mockQueueService.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 403 quando workspaceIds do JWT não incluir workspaceId em GET /api/web-chat/:workspaceId/threads/:threadId/messages', async () => {
            const res = await fetch(`${baseUrl}/web-chat/ws-100/threads/web:thread-1/messages`, {
                headers: {
                    Authorization: 'Bearer valid-jwt',
                },
            });

            expect(res.status).toBe(403);
            const body = await res.json();
            expect(body.error).toBe('Forbidden: access to this workspace is denied.');
            expect(mockChatRepository.findById).not.toHaveBeenCalled();
        });
    });

    describe('POST /api/web-chat/messages', () => {
        it('deve retornar 202 com threadId web:<uuid> e enfileirar dispatchMessageProcessing com canal web', async () => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'user@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-100'],
            });

            const res = await fetch(`${baseUrl}/web-chat/messages`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    workspaceId: 'ws-100',
                    text: 'Investigar latência alta no checkout',
                }),
            });

            expect(res.status).toBe(202);
            const body = await res.json();
            expect(body.workspaceId).toBe('ws-100');
            expect(body.status).toBe('queued');
            expect(body.threadId).toMatch(
                /^web:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            );
            expect(mockQueueService.dispatchMessageProcessing).toHaveBeenCalledWith(
                'web:ws-100',
                body.threadId,
                'Investigar latência alta no checkout',
                'web'
            );
        });
    });

    describe('GET /api/web-chat/:workspaceId/threads/:threadId/messages', () => {
        beforeEach(() => {
            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-1',
                email: 'user@acme.com',
                role: Role.OPERATOR,
                workspaceIds: ['ws-100'],
            });
        });

        it('deve retornar 200 omitindo mensagens system e suportar filtros ?after=<id> e ?since=<iso>', async () => {
            const t1 = new Date('2026-12-07T10:00:00.000Z');
            const t2 = new Date('2026-12-07T10:00:05.000Z');
            const t3 = new Date('2026-12-07T10:00:10.000Z');
            const t4 = new Date('2026-12-07T10:00:15.000Z');

            const threadId = 'web:thread-poll-1';
            chatStore.set(
                `ws-100:${threadId}`,
                new ChatContext(threadId, 'ws-100', [
                    new Message('msg-1', 'user', 'Qual o erro no pod?', t1),
                    new Message('msg-sys', 'system', 'Prompt interno confidencial', t2),
                    new Message('msg-2', 'assistant', 'Pod em CrashLoopBackOff.', t3),
                    new Message('msg-3', 'assistant', 'Verifique as variáveis de ambiente.', t4),
                ])
            );

            // Sem filtros: retorna user + assistant, omite system
            const fullRes = await fetch(`${baseUrl}/web-chat/ws-100/threads/${threadId}/messages`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });
            expect(fullRes.status).toBe(200);
            const fullBody = await fullRes.json();
            expect(fullBody).toEqual({
                threadId,
                workspaceId: 'ws-100',
                total: 3,
                messages: [
                    { id: 'msg-1', role: 'user', content: 'Qual o erro no pod?', timestamp: t1.toISOString() },
                    { id: 'msg-2', role: 'assistant', content: 'Pod em CrashLoopBackOff.', timestamp: t3.toISOString() },
                    { id: 'msg-3', role: 'assistant', content: 'Verifique as variáveis de ambiente.', timestamp: t4.toISOString() },
                ],
            });

            // Filtro ?after=<id>
            const afterRes = await fetch(
                `${baseUrl}/web-chat/ws-100/threads/${threadId}/messages?after=msg-1`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );
            expect(afterRes.status).toBe(200);
            const afterBody = await afterRes.json();
            expect(afterBody).toEqual({
                threadId,
                workspaceId: 'ws-100',
                total: 2,
                messages: [
                    { id: 'msg-2', role: 'assistant', content: 'Pod em CrashLoopBackOff.', timestamp: t3.toISOString() },
                    { id: 'msg-3', role: 'assistant', content: 'Verifique as variáveis de ambiente.', timestamp: t4.toISOString() },
                ],
            });

            // Filtro ?since=<iso>
            const sinceRes = await fetch(
                `${baseUrl}/web-chat/ws-100/threads/${threadId}/messages?since=${encodeURIComponent(t3.toISOString())}`,
                { headers: { Authorization: 'Bearer valid-jwt' } }
            );
            expect(sinceRes.status).toBe(200);
            const sinceBody = await sinceRes.json();
            expect(sinceBody).toEqual({
                threadId,
                workspaceId: 'ws-100',
                total: 1,
                messages: [
                    { id: 'msg-3', role: 'assistant', content: 'Verifique as variáveis de ambiente.', timestamp: t4.toISOString() },
                ],
            });
        });
    });

    describe('Fluxo End-to-End Simulado (POST -> ProcessAgentResponseUse -> GET)', () => {
        it('deve enviar via POST, processar com WebChatAdapter e retornar user + assistant via GET sem duplicatas nem vazamento de system', async () => {
            const workspaceId = 'ws-e2e';
            const userPrompt = 'Por que o serviço de pagamentos está retornando 502?';
            const assistantReply = 'Identificado timeout no upstream de pagamentos (502 Bad Gateway).';

            vi.mocked(LoginUserUseCase.verify).mockResolvedValue({
                sub: 'user-e2e',
                email: 'operator@acme.com',
                role: Role.OPERATOR,
                workspaceIds: [workspaceId],
            });

            const mockLlmProvider = {
                generateResponse: vi.fn().mockResolvedValue({
                    type: 'text',
                    content: assistantReply,
                }),
            };
            vi.mocked(LLMFactory.create).mockReturnValue(mockLlmProvider as any);

            const spaceMappingRepo: ISpaceMappingRepository = {
                findBySpaceId: vi.fn().mockResolvedValue(null),
                save: vi.fn().mockResolvedValue(undefined),
            };
            const tenantRepo: ITenantRepository = {
                findByWorkspaceId: vi.fn().mockResolvedValue(
                    new Tenant(
                        workspaceId,
                        { provider: 'openai', apiKey: 'sk-test', model: 'gpt-4o' },
                        { url: 'https://mcp.example.com', apiKey: 'mcp-key' },
                        true
                    )
                ),
                save: vi.fn().mockResolvedValue(undefined),
                updateLlmConfig: vi.fn().mockResolvedValue(true),
            };

            const harness = new AgentHarness();
            const orchestrator = new AgentOrchestrator(harness);
            const useCase = new ProcessAgentResponseUse(
                spaceMappingRepo,
                tenantRepo,
                mockChatRepository,
                orchestrator
            );

            // 1. POST /api/web-chat/messages
            const postRes = await fetch(`${baseUrl}/web-chat/messages`, {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer valid-jwt',
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    workspaceId,
                    text: userPrompt,
                }),
            });

            expect(postRes.status).toBe(202);
            const postBody = await postRes.json();
            const threadId: string = postBody.threadId;
            expect(threadId).toMatch(/^web:/);
            expect(mockQueueService.dispatchMessageProcessing).toHaveBeenCalledWith(
                `web:${workspaceId}`,
                threadId,
                userPrompt,
                'web'
            );

            // Simula presença de mensagem system interna persistida no histórico da thread
            const preContext = await mockChatRepository.findById(threadId, workspaceId);
            preContext.addMessage(new Message('sys-internal', 'system', 'Instrução interna do sistema'));
            await mockChatRepository.save(preContext);

            // 2. Worker executa ProcessAgentResponseUse com WebChatAdapter
            const [dispatchedSpaceId, dispatchedThreadId, dispatchedText] =
                vi.mocked(mockQueueService.dispatchMessageProcessing).mock.calls[0];
            const webChatAdapter = new WebChatAdapter(workspaceId, mockChatRepository);

            await useCase.execute(dispatchedSpaceId, dispatchedThreadId, dispatchedText, webChatAdapter);

            // 3. GET /api/web-chat/:workspaceId/threads/:threadId/messages
            const getRes = await fetch(`${baseUrl}/web-chat/${workspaceId}/threads/${threadId}/messages`, {
                headers: { Authorization: 'Bearer valid-jwt' },
            });

            expect(getRes.status).toBe(200);
            const getBody = await getRes.json();
            expect(getBody.threadId).toBe(threadId);
            expect(getBody.workspaceId).toBe(workspaceId);
            expect(getBody.total).toBe(2);
            expect(getBody.messages).toHaveLength(2);
            expect(getBody.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
            expect(getBody.messages[0].content).toBe(userPrompt);
            expect(getBody.messages[1].content).toBe(assistantReply);
        });
    });
});
