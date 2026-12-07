import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WebChatController } from './WebChatController.js';
import type { IQueueService } from '../domain/ports/IQueueService.js';
import type { IChatRepository } from '../domain/ports/IChatRepository.js';
import type { IdempotencyGuard } from '../infrastructure/resilience/IdempotencyGuard.js';
import { ChatContext } from '../domain/ChatContext.js';
import { Message } from '../domain/Message.js';

describe('WebChatController', () => {
    let queueServiceMock: IQueueService;
    let chatRepositoryMock: IChatRepository;
    let idempotencyGuardMock: IdempotencyGuard;
    let controller: WebChatController;

    const createMockRes = () => {
        const res: any = {};
        res.status = vi.fn().mockReturnValue(res);
        res.json = vi.fn().mockReturnValue(res);
        return res;
    };

    const authedUser = {
        sub: 'user-1',
        email: 'dev@acme.com',
        role: 'USER' as any,
        workspaceIds: ['ws-1', 'ws-2'],
    };

    beforeEach(() => {
        queueServiceMock = {
            dispatchMessageProcessing: vi.fn().mockResolvedValue(undefined),
            dispatchMemoryPromotion: vi.fn().mockResolvedValue(undefined),
            dispatchEvaluation: vi.fn().mockResolvedValue(undefined),
        };

        chatRepositoryMock = {
            findById: vi.fn().mockResolvedValue(new ChatContext('web:thread-1', 'ws-1', [])),
            save: vi.fn().mockResolvedValue(undefined),
        };

        idempotencyGuardMock = {
            isDuplicate: vi.fn().mockResolvedValue(false),
            ttlSeconds: 3600,
            prefix: 'idempotency:',
        } as unknown as IdempotencyGuard;

        controller = new WebChatController(queueServiceMock, chatRepositoryMock, idempotencyGuardMock);
    });

    describe('sendMessage', () => {
        it('deve retornar 202 e gerar novo threadId web:<uuid> quando threadId não for informado', async () => {
            const req: any = {
                user: authedUser,
                headers: {},
                body: {
                    workspaceId: 'ws-1',
                    text: '  Erro 500 no checkout  ',
                },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(res.status).toHaveBeenCalledWith(202);
            const payload = res.json.mock.calls[0][0];
            expect(payload.workspaceId).toBe('ws-1');
            expect(payload.status).toBe('queued');
            expect(payload.threadId).toMatch(
                /^web:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            );
            expect(queueServiceMock.dispatchMessageProcessing).toHaveBeenCalledWith(
                'web:ws-1',
                payload.threadId,
                'Erro 500 no checkout',
                'web'
            );
        });

        it('deve retornar 202 e reutilizar threadId informado no body', async () => {
            const req: any = {
                user: authedUser,
                headers: {},
                body: {
                    workspaceId: 'ws-1',
                    threadId: '  web:existing-thread  ',
                    text: 'Continuando investigação',
                },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(queueServiceMock.dispatchMessageProcessing).toHaveBeenCalledWith(
                'web:ws-1',
                'web:existing-thread',
                'Continuando investigação',
                'web'
            );
            expect(res.status).toHaveBeenCalledWith(202);
            expect(res.json).toHaveBeenCalledWith({
                threadId: 'web:existing-thread',
                workspaceId: 'ws-1',
                status: 'queued',
            });
        });

        it('deve retornar 400 quando workspaceId estiver ausente ou vazio', async () => {
            const req: any = {
                user: authedUser,
                body: { workspaceId: '   ', text: 'Olá' },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(queueServiceMock.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 400 quando text estiver ausente, vazio ou exceder 16000 caracteres', async () => {
            for (const invalidBody of [
                { workspaceId: 'ws-1' },
                { workspaceId: 'ws-1', text: '   ' },
                { workspaceId: 'ws-1', text: 12345 },
                { workspaceId: 'ws-1', text: 'a'.repeat(16001) },
            ]) {
                const req: any = { user: authedUser, body: invalidBody };
                const res = createMockRes();

                await controller.sendMessage(req, res);

                expect(res.status).toHaveBeenCalledWith(400);
            }
            expect(queueServiceMock.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 401 quando req.user estiver ausente', async () => {
            const req: any = {
                body: { workspaceId: 'ws-1', text: 'Olá' },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(queueServiceMock.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 403 quando usuário não pertencer ao workspaceId informado', async () => {
            const req: any = {
                user: authedUser,
                body: { workspaceId: 'ws-forbidden', text: 'Olá' },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(queueServiceMock.dispatchMessageProcessing).not.toHaveBeenCalled();
        });

        it('deve retornar 202 duplicate_ignored sem enfileirar quando x-idempotency-key for duplicada', async () => {
            vi.mocked(idempotencyGuardMock.isDuplicate).mockResolvedValue(true);

            const req: any = {
                user: authedUser,
                headers: { 'x-idempotency-key': 'req-abc-123' },
                body: {
                    workspaceId: 'ws-1',
                    threadId: 'web:th-1',
                    text: 'Mensagem repetida',
                },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            const expectedHash = crypto
                .createHash('sha256')
                .update('ws-1:web:th-1:req-abc-123')
                .digest('hex');

            expect(idempotencyGuardMock.isDuplicate).toHaveBeenCalledWith(expectedHash);
            expect(queueServiceMock.dispatchMessageProcessing).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(202);
            expect(res.json).toHaveBeenCalledWith({
                threadId: 'web:th-1',
                workspaceId: 'ws-1',
                status: 'duplicate_ignored',
            });
        });

        it('deve retornar 500 sem vazar detalhes internos se a fila lançar erro', async () => {
            vi.mocked(queueServiceMock.dispatchMessageProcessing).mockRejectedValue(
                new Error('Redis connection refused')
            );

            const req: any = {
                user: authedUser,
                headers: {},
                body: { workspaceId: 'ws-1', text: 'Olá' },
            };
            const res = createMockRes();

            await controller.sendMessage(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to process web chat message.',
            });
        });
    });

    describe('getMessages', () => {
        it('deve retornar 200 com mensagens user e assistant omitindo mensagens system', async () => {
            const t1 = new Date('2026-12-07T10:00:00.000Z');
            const t2 = new Date('2026-12-07T10:00:05.000Z');
            const t3 = new Date('2026-12-07T10:00:10.000Z');

            vi.mocked(chatRepositoryMock.findById).mockResolvedValue(
                new ChatContext('web:th-1', 'ws-1', [
                    new Message('m1', 'user', 'Qual o erro?', t1),
                    new Message('m-sys', 'system', '{"tool":"secret"}', t2),
                    new Message('m2', 'assistant', 'Erro 502 identificado.', t3),
                ])
            );

            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: {},
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(chatRepositoryMock.findById).toHaveBeenCalledWith('web:th-1', 'ws-1');
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                threadId: 'web:th-1',
                workspaceId: 'ws-1',
                total: 2,
                messages: [
                    { id: 'm1', role: 'user', content: 'Qual o erro?', timestamp: t1.toISOString() },
                    { id: 'm2', role: 'assistant', content: 'Erro 502 identificado.', timestamp: t3.toISOString() },
                ],
            });
        });

        it('deve suportar polling incremental com query param ?after=<id>', async () => {
            const t1 = new Date('2026-12-07T10:00:00.000Z');
            const t2 = new Date('2026-12-07T10:00:05.000Z');
            const t3 = new Date('2026-12-07T10:00:10.000Z');

            vi.mocked(chatRepositoryMock.findById).mockResolvedValue(
                new ChatContext('web:th-1', 'ws-1', [
                    new Message('m1', 'user', 'Oi', t1),
                    new Message('m2', 'assistant', 'Resposta 1', t2),
                    new Message('m3', 'assistant', 'Resposta 2', t3),
                ])
            );

            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: { after: 'm1' },
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                threadId: 'web:th-1',
                workspaceId: 'ws-1',
                total: 2,
                messages: [
                    { id: 'm2', role: 'assistant', content: 'Resposta 1', timestamp: t2.toISOString() },
                    { id: 'm3', role: 'assistant', content: 'Resposta 2', timestamp: t3.toISOString() },
                ],
            });
        });

        it('deve filtrar mensagens por timestamp usando query param ?since=<iso>', async () => {
            const t1 = new Date('2026-12-07T10:00:00.000Z');
            const t2 = new Date('2026-12-07T10:00:05.000Z');
            const t3 = new Date('2026-12-07T10:00:10.000Z');

            vi.mocked(chatRepositoryMock.findById).mockResolvedValue(
                new ChatContext('web:th-1', 'ws-1', [
                    new Message('m1', 'user', 'Antiga', t1),
                    new Message('m2', 'assistant', 'Exata no cutoff', t2),
                    new Message('m3', 'assistant', 'Nova', t3),
                ])
            );

            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: { since: t2.toISOString() },
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                threadId: 'web:th-1',
                workspaceId: 'ws-1',
                total: 1,
                messages: [
                    { id: 'm3', role: 'assistant', content: 'Nova', timestamp: t3.toISOString() },
                ],
            });
        });

        it('deve retornar 400 quando ?since= for inválido', async () => {
            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: { since: 'not-a-date' },
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(chatRepositoryMock.findById).not.toHaveBeenCalled();
        });

        it('deve retornar 401 quando req.user estiver ausente', async () => {
            const req: any = {
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: {},
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(chatRepositoryMock.findById).not.toHaveBeenCalled();
        });

        it('deve retornar 403 quando usuário não pertencer ao workspaceId da rota', async () => {
            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-other', threadId: 'web:th-1' },
                query: {},
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(chatRepositoryMock.findById).not.toHaveBeenCalled();
        });

        it('deve retornar 500 sem vazar detalhes internos se chatRepository lançar erro', async () => {
            vi.mocked(chatRepositoryMock.findById).mockRejectedValue(new Error('Mongo read error'));

            const req: any = {
                user: authedUser,
                params: { workspaceId: 'ws-1', threadId: 'web:th-1' },
                query: {},
            };
            const res = createMockRes();

            await controller.getMessages(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to retrieve web chat messages.',
            });
        });
    });
});
