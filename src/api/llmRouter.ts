import { Router } from 'express';
import type { LLMModelsController } from '../controllers/LLMModelsController.js';
import { authMiddleware } from './middlewares/authMiddleware.js';
import { tenantRateLimiter } from './middlewares/rateLimiter.js';
import { tenantGuard } from './middlewares/tenantGuard.js';
import { auditLogger } from './middlewares/auditLogger.js';

export function createLlmRouter(controller: LLMModelsController): Router {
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

    return router;
}
