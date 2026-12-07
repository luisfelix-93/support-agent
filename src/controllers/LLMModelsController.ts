import type { Request, Response } from 'express';
import { logger } from '../config/logger.js';
import type { CopilotModelCatalogService } from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';

const log = logger.child({ module: 'LLMModelsController' });

export class LLMModelsController {
    constructor(private readonly catalogService: CopilotModelCatalogService) {}

    async listCopilotModels(req: Request, res: Response): Promise<Response> {
        if (!req.user) {
            return res.status(401).json({ error: 'Unauthorized: authentication required.' });
        }

        const workspaceId = this.extractStringParam(req.params?.workspaceId);
        if (!workspaceId) {
            return res.status(400).json({ error: 'workspaceId is required.' });
        }

        const userWorkspaces = req.user.workspaceIds ?? [];
        if (!userWorkspaces.includes(workspaceId)) {
            return res.status(403).json({ error: 'Forbidden: access to this workspace is denied.' });
        }

        try {
            const models = await this.catalogService.listModels(workspaceId);
            return res.status(200).json({
                provider: 'github-copilot',
                workspaceId,
                models,
            });
        } catch (error) {
            if (error instanceof CopilotNotConnectedError) {
                return res.status(412).json({ error: error.message });
            }

            log.error({ err: error, workspaceId }, 'Erro ao listar modelos do GitHub Copilot.');
            return res.status(502).json({
                error:
                    error instanceof Error
                        ? error.message
                        : 'Failed to fetch GitHub Copilot models.',
            });
        }
    }

    private extractStringParam(value: unknown): string | undefined {
        if (typeof value === 'string') {
            const trimmed = value.trim();
            return trimmed.length > 0 ? trimmed : undefined;
        }
        if (Array.isArray(value) && typeof value[0] === 'string') {
            const trimmed = value[0].trim();
            return trimmed.length > 0 ? trimmed : undefined;
        }
        return undefined;
    }
}
