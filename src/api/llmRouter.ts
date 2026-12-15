import { Router } from 'express';
import type { LLMModelsController } from '../controllers/LLMModelsController.js';
import type { WorkspaceLlmConfigController } from '../controllers/WorkspaceLlmConfigController.js';
import { authMiddleware } from './middlewares/authMiddleware.js';
import { tenantRateLimiter } from './middlewares/rateLimiter.js';
import { tenantGuard } from './middlewares/tenantGuard.js';
import { requireRole } from './middlewares/requireRole.js';
import { auditLogger } from './middlewares/auditLogger.js';
import { Role } from '../domain/Role.js';

export function createLlmRouter(
    controller: LLMModelsController,
    configController?: WorkspaceLlmConfigController
): Router {
    const router = Router();

    router.get(
        '/llm/copilot/:workspaceId/models',
        authMiddleware,
        tenantRateLimiter,
        tenantGuard('workspaceId'),
        auditLogger('list-copilot-models'),
        (req, res) => {
            void controller.listCopilotModels(req, res);
        }
    );

    if (configController) {
        router.get(
            '/llm/:workspaceId/config',
            authMiddleware,
            tenantRateLimiter,
            tenantGuard('workspaceId'),
            auditLogger('get-workspace-llm-config'),
            (req, res) => {
                void configController.getConfig(req, res);
            }
        );

        router.patch(
            '/llm/:workspaceId/config',
            authMiddleware,
            tenantRateLimiter,
            tenantGuard('workspaceId'),
            requireRole(Role.ADMIN),
            auditLogger('update-workspace-llm-config'),
            (req, res) => {
                void configController.updateConfig(req, res);
            }
        );
    }

    return router;
}
