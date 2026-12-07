import { Router } from 'express';
import type { CopilotAuthController } from '../controllers/CopilotAuthController.js';
import { authMiddleware } from './middlewares/authMiddleware.js';
import { tenantRateLimiter } from './middlewares/rateLimiter.js';
import { tenantGuard } from './middlewares/tenantGuard.js';
import { requireRole } from './middlewares/requireRole.js';
import { auditLogger } from './middlewares/auditLogger.js';
import { Role } from '../domain/Role.js';

export function createCopilotAuthRouter(controller: CopilotAuthController): Router {
    const router = Router();

    router.post(
        '/auth/copilot/:workspaceId/device',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        requireRole(Role.ADMIN),
        auditLogger('copilot-device-start'),
        (req, res) => {
            void controller.startDeviceFlow(req, res);
        }
    );

    router.get(
        '/auth/copilot/:workspaceId/device/:sessionId/status',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        auditLogger('copilot-device-status'),
        (req, res) => {
            void controller.getDeviceStatus(req, res);
        }
    );

    router.get(
        '/auth/copilot/:workspaceId/device/:sessionId/events',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        auditLogger('copilot-device-events'),
        (req, res) => {
            void controller.streamDeviceEvents(req, res);
        }
    );

    router.get(
        '/auth/copilot/:workspaceId/status',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        auditLogger('copilot-connection-status'),
        (req, res) => {
            void controller.getConnectionStatus(req, res);
        }
    );

    router.delete(
        '/auth/copilot/:workspaceId',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        requireRole(Role.ADMIN),
        auditLogger('copilot-disconnect'),
        (req, res) => {
            void controller.disconnect(req, res);
        }
    );

    return router;
}
