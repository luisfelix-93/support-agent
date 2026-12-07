import crypto from 'crypto';
import type { Request, Response } from 'express';
import type { IQueueService } from '../domain/ports/IQueueService.js';
import type { IChatRepository } from '../domain/ports/IChatRepository.js';
import type { IdempotencyGuard } from '../infrastructure/resilience/IdempotencyGuard.js';
import { logger } from '../config/logger.js';

const log = logger.child({ module: 'WebChatController' });
const MAX_MESSAGE_LENGTH = 16000;

export class WebChatController {
    constructor(
        private readonly queueService: IQueueService,
        private readonly chatRepository: IChatRepository,
        private readonly idempotencyGuard?: IdempotencyGuard
    ) {}

    async sendMessage(req: Request, res: Response): Promise<Response> {
        const rawWorkspaceId = req.body?.workspaceId;
        const workspaceId = typeof rawWorkspaceId === 'string' ? rawWorkspaceId.trim() : '';

        if (!workspaceId) {
            return res.status(400).json({ error: 'workspaceId is required and must be a non-empty string.' });
        }

        if (!this.authorizeWorkspace(req, res, workspaceId)) {
            return res;
        }

        const rawText = req.body?.text;
        if (typeof rawText !== 'string') {
            return res.status(400).json({ error: 'text must be a non-empty string up to 16000 characters.' });
        }

        const trimmedText = rawText.trim();
        if (trimmedText.length === 0 || trimmedText.length > MAX_MESSAGE_LENGTH) {
            return res.status(400).json({ error: 'text must be a non-empty string up to 16000 characters.' });
        }

        const rawThreadId = req.body?.threadId;
        const resolvedThreadId =
            typeof rawThreadId === 'string' && rawThreadId.trim().length > 0
                ? rawThreadId.trim()
                : `web:${crypto.randomUUID()}`;

        try {
            const idempotencyKey = this.extractStringParam(
                req.headers?.['x-idempotency-key'] ?? req.headers?.['idempotency-key']
            );

            if (idempotencyKey && this.idempotencyGuard) {
                const hash = crypto
                    .createHash('sha256')
                    .update(`${workspaceId}:${resolvedThreadId}:${idempotencyKey}`)
                    .digest('hex');

                const isDuplicate = await this.idempotencyGuard.isDuplicate(hash);
                if (isDuplicate) {
                    log.info(
                        { workspaceId, threadId: resolvedThreadId },
                        'Requisição duplicada ignorada pelo WebChatController.'
                    );
                    return res.status(202).json({
                        threadId: resolvedThreadId,
                        workspaceId,
                        status: 'duplicate_ignored',
                    });
                }
            }

            await this.queueService.dispatchMessageProcessing(
                `web:${workspaceId}`,
                resolvedThreadId,
                trimmedText,
                'web'
            );

            return res.status(202).json({
                threadId: resolvedThreadId,
                workspaceId,
                status: 'queued',
            });
        } catch (error) {
            log.error({ err: error, workspaceId, threadId: resolvedThreadId }, 'Erro ao processar mensagem do Web Chat.');
            return res.status(500).json({ error: 'Failed to process web chat message.' });
        }
    }

    async getMessages(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);
        const threadId = this.extractStringParam(req.params?.threadId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return res;
        }

        if (!threadId) {
            return res.status(400).json({ error: 'threadId is required.' });
        }

        const rawSince = req.query?.since;
        let sinceMs: number | undefined;
        if (rawSince !== undefined) {
            const sinceStr = this.extractStringParam(rawSince);
            if (sinceStr === undefined) {
                return res.status(400).json({ error: 'Invalid since timestamp parameter.' });
            }
            if (sinceStr.length > 0) {
                const parsed = Date.parse(sinceStr);
                if (Number.isNaN(parsed)) {
                    return res.status(400).json({ error: 'Invalid since timestamp parameter.' });
                }
                sinceMs = parsed;
            }
        }

        try {
            const context = await this.chatRepository.findById(threadId, workspaceId);
            let visibleMessages = context.messages.filter(
                (msg) => msg.role === 'user' || msg.role === 'assistant'
            );

            const afterId = this.extractStringParam(req.query?.after);
            if (afterId) {
                const afterIndex = visibleMessages.findIndex((msg) => msg.id === afterId);
                if (afterIndex !== -1) {
                    visibleMessages = visibleMessages.slice(afterIndex + 1);
                }
            }

            if (sinceMs !== undefined) {
                const minTimestamp = sinceMs;
                visibleMessages = visibleMessages.filter((msg) => msg.timestamp.getTime() > minTimestamp);
            }

            const messages = visibleMessages.map((m) => ({
                id: m.id,
                role: m.role,
                content: m.content,
                timestamp: m.timestamp.toISOString(),
            }));

            return res.status(200).json({
                threadId,
                workspaceId,
                messages,
                total: messages.length,
            });
        } catch (error) {
            log.error({ err: error, workspaceId, threadId }, 'Erro ao buscar mensagens do Web Chat.');
            return res.status(500).json({ error: 'Failed to retrieve web chat messages.' });
        }
    }

    private extractStringParam(value: unknown): string | undefined {
        if (typeof value === 'string') {
            return value.trim();
        }
        if (Array.isArray(value) && typeof value[0] === 'string') {
            return value[0].trim();
        }
        return undefined;
    }

    private authorizeWorkspace(req: Request, res: Response, workspaceId: string | undefined): boolean {
        if (!req.user) {
            res.status(401).json({ error: 'Unauthorized: authentication required.' });
            return false;
        }

        const userWorkspaces = req.user.workspaceIds ?? [];
        if (!workspaceId || !userWorkspaces.includes(workspaceId)) {
            res.status(403).json({ error: 'Forbidden: access to this workspace is denied.' });
            return false;
        }

        return true;
    }
}
