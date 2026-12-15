import type { Request, Response } from 'express';
import { logger } from '../config/logger.js';
import { CopilotUpstreamError } from '../infrastructure/llm/CopilotModelCatalogService.js';
import { CopilotNotConnectedError } from '../infrastructure/llm/CopilotTokenService.js';
import {
    GetWorkspaceLlmConfigUseCase,
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from '../usecases/GetWorkspaceLlmConfigUseCase.js';
import type { UpdateWorkspaceLlmConfigUseCase } from '../usecases/UpdateWorkspaceLlmConfigUseCase.js';

const log = logger.child({ module: 'WorkspaceLlmConfigController' });

export class WorkspaceLlmConfigController {
    constructor(
        private readonly getWorkspaceLlmConfigUseCase: Pick<GetWorkspaceLlmConfigUseCase, 'execute'>,
        private readonly updateWorkspaceLlmConfigUseCase: Pick<
            UpdateWorkspaceLlmConfigUseCase,
            'execute'
        >
    ) {}

    async getConfig(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);

        if (!this.authorizeWorkspace(req, res, workspaceId)) {
            return res;
        }

        try {
            const config = await this.getWorkspaceLlmConfigUseCase.execute(workspaceId);
            return res.status(200).json(config);
        } catch (error) {
            if (error instanceof InvalidWorkspaceLlmConfigError) {
                return res.status(400).json({ error: error.message });
            }
            if (error instanceof WorkspaceNotFoundError) {
                return res.status(404).json({ error: error.message });
            }

            log.error({ err: error, workspaceId }, 'Erro ao consultar configuração LLM do workspace.');
            return res.status(500).json({
                error: 'Failed to retrieve workspace LLM configuration.',
            });
        }
    }

    async updateConfig(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);

        if (!this.authorizeWorkspace(req, res, workspaceId)) {
            return res;
        }

        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
            return res.status(400).json({ error: 'Request body must be a JSON object.' });
        }

        const { provider, model, apiKey } = req.body as Record<string, unknown>;

        try {
            const updated = await this.updateWorkspaceLlmConfigUseCase.execute({
                workspaceId,
                provider,
                model,
                apiKey,
            });
            return res.status(200).json(updated);
        } catch (error) {
            if (error instanceof InvalidWorkspaceLlmConfigError) {
                return res.status(400).json({ error: error.message });
            }
            if (error instanceof WorkspaceNotFoundError) {
                return res.status(404).json({ error: error.message });
            }
            if (error instanceof CopilotNotConnectedError) {
                return res.status(412).json({ error: error.message });
            }
            if (error instanceof CopilotUpstreamError) {
                log.error(
                    { err: error, workspaceId },
                    'Erro upstream ao validar modelos do GitHub Copilot.'
                );
                return res.status(502).json({ error: 'Failed to retrieve GitHub Copilot models.' });
            }

            log.error({ err: error, workspaceId }, 'Erro ao atualizar configuração LLM do workspace.');
            return res.status(500).json({
                error: 'Failed to update workspace LLM configuration.',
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

    private authorizeWorkspace(
        req: Request,
        res: Response,
        workspaceId: string | undefined
    ): workspaceId is string {
        if (!req.user) {
            res.status(401).json({ error: 'Unauthorized: authentication required.' });
            return false;
        }

        if (!workspaceId) {
            res.status(400).json({ error: 'workspaceId is required.' });
            return false;
        }

        const userWorkspaces = req.user.workspaceIds ?? [];
        if (!userWorkspaces.includes(workspaceId)) {
            res.status(403).json({ error: 'Forbidden: access to this workspace is denied.' });
            return false;
        }

        return true;
    }
}
