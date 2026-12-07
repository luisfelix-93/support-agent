import { Router } from 'express';
import { webChatController } from '../config/container.js';
import { authMiddleware } from './middlewares/authMiddleware.js';
import { tenantRateLimiter } from './middlewares/rateLimiter.js';
import { tenantGuard } from './middlewares/tenantGuard.js';
import { auditLogger } from './middlewares/auditLogger.js';

const router = Router();

/**
 * POST /api/web-chat/messages
 * Envia uma mensagem do Web Chat para processamento assíncrono pelo agente.
 */
router.post(
    '/web-chat/messages',
    authMiddleware,
    tenantRateLimiter,
    tenantGuard('workspaceId'),
    auditLogger('web-chat-send'),
    (req, res) => {
        void webChatController.sendMessage(req, res);
    }
);

/**
 * GET /api/web-chat/:workspaceId/threads/:threadId/messages
 * Realiza polling das mensagens de uma thread do Web Chat.
 */
router.get(
    '/web-chat/:workspaceId/threads/:threadId/messages',
    authMiddleware,
    tenantRateLimiter,
    tenantGuard('workspaceId'),
    auditLogger('web-chat-poll'),
    (req, res) => {
        void webChatController.getMessages(req, res);
    }
);

export default router;
