import type { Request, Response } from 'express';
import type { GitHubDeviceAuthService } from '../infrastructure/llm/GitHubDeviceAuthService.js';
import { logger } from '../config/logger.js';
import {
    CopilotDisconnectConflictError,
    type DisconnectCopilotUseCase,
} from '../usecases/DisconnectCopilotUseCase.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from '../usecases/GetWorkspaceLlmConfigUseCase.js';

const log = logger.child({ module: 'CopilotAuthController' });
const HEARTBEAT_INTERVAL_MS = 15_000;

export class CopilotAuthController {
    constructor(
        private readonly deviceAuthService: GitHubDeviceAuthService,
        private readonly disconnectCopilotUseCase?: Pick<DisconnectCopilotUseCase, 'execute'>
    ) {}

    async startDeviceFlow(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return res;
        }

        try {
            const result = await this.deviceAuthService.startDeviceFlow(workspaceId, req.user?.sub);
            return res.status(201).json(result);
        } catch (error) {
            log.error({ err: error, workspaceId }, 'Erro ao iniciar GitHub Copilot Device Flow.');
            return res.status(502).json({ error: 'Failed to start GitHub Copilot device flow.' });
        }
    }

    async getDeviceStatus(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);
        const sessionId = this.extractStringParam(req.params?.sessionId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return res;
        }

        if (!sessionId) {
            return res.status(400).json({ error: 'sessionId is required.' });
        }

        try {
            const status = await this.deviceAuthService.getSessionStatus(sessionId, workspaceId);
            if (!status) {
                return res.status(404).json({ error: 'Device authorization session not found.' });
            }

            return res.status(200).json(status);
        } catch (error) {
            log.error({ err: error, workspaceId, sessionId }, 'Erro ao consultar status da sessão Device Flow.');
            return res.status(500).json({ error: 'Failed to retrieve device authorization status.' });
        }
    }

    async streamDeviceEvents(req: Request, res: Response): Promise<void> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);
        const sessionId = this.extractStringParam(req.params?.sessionId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return;
        }

        if (!sessionId) {
            res.status(400).json({ error: 'sessionId is required.' });
            return;
        }

        try {
            const initialState = await this.deviceAuthService.getSessionStatus(sessionId, workspaceId);
            if (!initialState) {
                res.status(404).json({ error: 'Device authorization session not found.' });
                return;
            }

            res.status(200);
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders?.();

            res.write(`event: status\ndata: ${JSON.stringify(initialState)}\n\n`);

            if (initialState.status !== 'pending') {
                res.end();
                return;
            }

            let closed = false;
            let unsubscribe: (() => void) | undefined;
            let heartbeatTimer: NodeJS.Timeout | undefined;

            const cleanup = () => {
                if (closed) {
                    return;
                }
                closed = true;
                if (heartbeatTimer) {
                    clearInterval(heartbeatTimer);
                    heartbeatTimer = undefined;
                }
                if (unsubscribe) {
                    unsubscribe();
                    unsubscribe = undefined;
                }
                req.off?.('close', cleanup);
                res.off?.('close', cleanup);
            };

            req.on?.('close', cleanup);
            res.on?.('close', cleanup);

            unsubscribe = this.deviceAuthService.subscribeSession(sessionId, (state) => {
                if (closed) {
                    return;
                }
                res.write(`event: status\ndata: ${JSON.stringify(state)}\n\n`);
                if (state.status !== 'pending') {
                    cleanup();
                    res.end();
                }
            });

            // Revalida o status após assinar para evitar corrida TOCTOU caso finalize entre getSessionStatus e subscribeSession
            const latestState = await this.deviceAuthService.getSessionStatus(sessionId, workspaceId);
            if (closed) {
                return;
            }
            if (!latestState) {
                cleanup();
                res.end();
                return;
            }
            if (latestState.status !== 'pending') {
                res.write(`event: status\ndata: ${JSON.stringify(latestState)}\n\n`);
                cleanup();
                res.end();
                return;
            }

            heartbeatTimer = setInterval(() => {
                if (!closed) {
                    res.write(': ping\n\n');
                }
            }, HEARTBEAT_INTERVAL_MS);
            heartbeatTimer.unref?.();
        } catch (error) {
            log.error({ err: error, workspaceId, sessionId }, 'Erro ao iniciar stream SSE do GitHub Copilot.');
            if (!res.headersSent) {
                res.status(500).json({ error: 'Failed to stream device authorization events.' });
            } else {
                res.end();
            }
        }
    }

    async getConnectionStatus(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return res;
        }

        try {
            const status = await this.deviceAuthService.getConnectionStatus(workspaceId);
            return res.status(200).json(status);
        } catch (error) {
            log.error({ err: error, workspaceId }, 'Erro ao consultar status de conexão do GitHub Copilot.');
            return res.status(500).json({ error: 'Failed to retrieve Copilot connection status.' });
        }
    }

    async disconnect(req: Request, res: Response): Promise<Response> {
        const workspaceId = this.extractStringParam(req.params?.workspaceId);

        if (!this.authorizeWorkspace(req, res, workspaceId) || !workspaceId) {
            return res;
        }

        try {
            if (this.disconnectCopilotUseCase) {
                const result = await this.disconnectCopilotUseCase.execute(workspaceId);
                return res.status(200).json(result);
            }

            await this.deviceAuthService.disconnect(workspaceId);
            return res.status(200).json({ status: 'disconnected', workspaceId });
        } catch (error) {
            if (error instanceof CopilotDisconnectConflictError) {
                return res.status(409).json({ error: error.message });
            }
            if (error instanceof InvalidWorkspaceLlmConfigError) {
                return res.status(400).json({ error: error.message });
            }
            if (error instanceof WorkspaceNotFoundError) {
                return res.status(404).json({ error: error.message });
            }

            log.error({ err: error, workspaceId }, 'Erro ao desconectar GitHub Copilot.');
            return res.status(500).json({ error: 'Failed to disconnect GitHub Copilot.' });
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
