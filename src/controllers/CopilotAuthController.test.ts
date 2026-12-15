import { EventEmitter } from 'events';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CopilotAuthController } from './CopilotAuthController.js';
import type {
    GitHubDeviceAuthService,
    PublicDeviceSessionState,
} from '../infrastructure/llm/GitHubDeviceAuthService.js';
import {
    CopilotDisconnectConflictError,
    type DisconnectCopilotResult,
} from '../usecases/DisconnectCopilotUseCase.js';
import {
    InvalidWorkspaceLlmConfigError,
    WorkspaceNotFoundError,
} from '../usecases/GetWorkspaceLlmConfigUseCase.js';

describe('CopilotAuthController', () => {
    let deviceAuthServiceMock: {
        startDeviceFlow: ReturnType<typeof vi.fn>;
        getSessionStatus: ReturnType<typeof vi.fn>;
        subscribeSession: ReturnType<typeof vi.fn>;
        getConnectionStatus: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
    };
    let controller: CopilotAuthController;

    const authedUser = {
        sub: 'user-1',
        email: 'dev@acme.com',
        role: 'USER' as any,
        workspaceIds: ['ws-1', 'ws-2'],
    };

    const createMockRes = () => {
        const res = new EventEmitter() as any;
        res.headersSent = false;
        res.status = vi.fn().mockReturnValue(res);
        res.json = vi.fn().mockImplementation((payload: unknown) => {
            res.headersSent = true;
            return payload;
        });
        res.setHeader = vi.fn().mockReturnValue(res);
        res.flushHeaders = vi.fn().mockImplementation(() => {
            res.headersSent = true;
        });
        res.write = vi.fn().mockReturnValue(true);
        res.end = vi.fn().mockImplementation(() => res);
        return res;
    };

    const createMockReq = (overrides: Record<string, unknown> = {}) => {
        const req = new EventEmitter() as any;
        req.user = authedUser;
        req.params = { workspaceId: 'ws-1' };
        Object.assign(req, overrides);
        return req;
    };

    beforeEach(() => {
        deviceAuthServiceMock = {
            startDeviceFlow: vi.fn(),
            getSessionStatus: vi.fn(),
            subscribeSession: vi.fn().mockReturnValue(vi.fn()),
            getConnectionStatus: vi.fn(),
            disconnect: vi.fn(),
        };

        controller = new CopilotAuthController(
            deviceAuthServiceMock as unknown as GitHubDeviceAuthService
        );
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    describe('autorização (401 / 403)', () => {
        it('deve retornar 401 quando req.user estiver ausente', async () => {
            const req = createMockReq({ user: undefined, params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.startDeviceFlow(req, res);

            expect(res.status).toHaveBeenCalledWith(401);
            expect(deviceAuthServiceMock.startDeviceFlow).not.toHaveBeenCalled();
        });

        it('deve retornar 403 quando usuário não pertencer ao workspaceId', async () => {
            const req = createMockReq({ params: { workspaceId: 'ws-forbidden' } });
            const res = createMockRes();

            await controller.getConnectionStatus(req, res);

            expect(res.status).toHaveBeenCalledWith(403);
            expect(deviceAuthServiceMock.getConnectionStatus).not.toHaveBeenCalled();
        });
    });

    describe('startDeviceFlow', () => {
        it('deve retornar 201 com dados da sessão ao iniciar device flow', async () => {
            const expected = {
                sessionId: 'sess-123',
                userCode: 'ABCD-1234',
                verificationUri: 'https://github.com/login/device',
                expiresIn: 900,
                interval: 5,
            };
            deviceAuthServiceMock.startDeviceFlow.mockResolvedValue(expected);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.startDeviceFlow(req, res);

            expect(deviceAuthServiceMock.startDeviceFlow).toHaveBeenCalledWith('ws-1', 'user-1');
            expect(res.status).toHaveBeenCalledWith(201);
            expect(res.json).toHaveBeenCalledWith(expected);
        });

        it('deve retornar 502 se o upstream do GitHub falhar', async () => {
            deviceAuthServiceMock.startDeviceFlow.mockRejectedValue(
                new Error('GitHub device flow initiation failed')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.startDeviceFlow(req, res);

            expect(res.status).toHaveBeenCalledWith(502);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to start GitHub Copilot device flow.',
            });
        });
    });

    describe('getDeviceStatus', () => {
        it('deve retornar 200 com o estado público da sessão', async () => {
            const state: PublicDeviceSessionState = {
                sessionId: 'sess-123',
                status: 'pending',
                userCode: 'ABCD-1234',
                verificationUri: 'https://github.com/login/device',
                expiresAt: '2026-12-07T18:15:00.000Z',
            };
            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(state);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'sess-123' } });
            const res = createMockRes();

            await controller.getDeviceStatus(req, res);

            expect(deviceAuthServiceMock.getSessionStatus).toHaveBeenCalledWith('sess-123', 'ws-1');
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(state);
        });

        it('deve retornar 404 quando a sessão não existir ou pertencer a outro workspace', async () => {
            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(null);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'missing' } });
            const res = createMockRes();

            await controller.getDeviceStatus(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
        });
    });

    describe('streamDeviceEvents', () => {
        it('deve retornar 404 se a sessão não existir', async () => {
            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(null);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'missing' } });
            const res = createMockRes();

            await controller.streamDeviceEvents(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
            expect(deviceAuthServiceMock.subscribeSession).not.toHaveBeenCalled();
        });

        it('deve enviar headers SSE, evento inicial e encerrar imediatamente se status inicial não for pending', async () => {
            const initialState: PublicDeviceSessionState = {
                sessionId: 'sess-done',
                status: 'authorized',
                userCode: 'DONE-1111',
                verificationUri: 'https://github.com/login/device',
                expiresAt: '2026-12-07T18:15:00.000Z',
                githubLogin: 'octocat',
            };
            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(initialState);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'sess-done' } });
            const res = createMockRes();

            await controller.streamDeviceEvents(req, res);

            expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/event-stream');
            expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-cache');
            expect(res.setHeader).toHaveBeenCalledWith('Connection', 'keep-alive');
            expect(res.setHeader).toHaveBeenCalledWith('X-Accel-Buffering', 'no');
            expect(res.flushHeaders).toHaveBeenCalledTimes(1);
            expect(res.write).toHaveBeenCalledWith(
                `event: status\ndata: ${JSON.stringify(initialState)}\n\n`
            );
            expect(res.end).toHaveBeenCalledTimes(1);
            expect(deviceAuthServiceMock.subscribeSession).not.toHaveBeenCalled();
        });

        it('deve transmitir transição pending -> authorized, enviar heartbeat e encerrar stream', async () => {
            vi.useFakeTimers();

            const initialState: PublicDeviceSessionState = {
                sessionId: 'sess-live',
                status: 'pending',
                userCode: 'LIVE-2222',
                verificationUri: 'https://github.com/login/device',
                expiresAt: '2026-12-07T18:15:00.000Z',
            };
            const authorizedState: PublicDeviceSessionState = {
                ...initialState,
                status: 'authorized',
                githubLogin: 'copilot-dev',
            };

            let capturedListener: ((state: PublicDeviceSessionState) => void) | undefined;
            const unsubscribeMock = vi.fn();

            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(initialState);
            deviceAuthServiceMock.subscribeSession.mockImplementation(
                (_sessionId: string, listener: (state: PublicDeviceSessionState) => void) => {
                    capturedListener = listener;
                    return unsubscribeMock;
                }
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'sess-live' } });
            const res = createMockRes();

            await controller.streamDeviceEvents(req, res);

            expect(res.write).toHaveBeenCalledWith(
                `event: status\ndata: ${JSON.stringify(initialState)}\n\n`
            );
            expect(res.end).not.toHaveBeenCalled();

            await vi.advanceTimersByTimeAsync(15_000);
            expect(res.write).toHaveBeenCalledWith(': ping\n\n');

            capturedListener!(authorizedState);

            expect(res.write).toHaveBeenCalledWith(
                `event: status\ndata: ${JSON.stringify(authorizedState)}\n\n`
            );
            expect(unsubscribeMock).toHaveBeenCalledTimes(1);
            expect(res.end).toHaveBeenCalledTimes(1);

            // Heartbeat não deve mais disparar após encerramento
            const writeCountAfterEnd = res.write.mock.calls.length;
            await vi.advanceTimersByTimeAsync(30_000);
            expect(res.write).toHaveBeenCalledTimes(writeCountAfterEnd);
        });

        it('deve limpar assinatura e heartbeat quando a conexão fechar via evento close', async () => {
            vi.useFakeTimers();

            const initialState: PublicDeviceSessionState = {
                sessionId: 'sess-close',
                status: 'pending',
                userCode: 'CLOS-3333',
                verificationUri: 'https://github.com/login/device',
                expiresAt: '2026-12-07T18:15:00.000Z',
            };
            const unsubscribeMock = vi.fn();

            deviceAuthServiceMock.getSessionStatus.mockResolvedValue(initialState);
            deviceAuthServiceMock.subscribeSession.mockReturnValue(unsubscribeMock);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'sess-close' } });
            const res = createMockRes();

            await controller.streamDeviceEvents(req, res);

            req.emit('close');

            expect(unsubscribeMock).toHaveBeenCalledTimes(1);
            const writeCountAfterClose = res.write.mock.calls.length;
            await vi.advanceTimersByTimeAsync(30_000);
            expect(res.write).toHaveBeenCalledTimes(writeCountAfterClose);
        });

        it('deve emitir estado terminal e encerrar stream se a sessão finalizar entre getSessionStatus e subscribeSession (TOCTOU)', async () => {
            const initialState: PublicDeviceSessionState = {
                sessionId: 'sess-toctou',
                status: 'pending',
                userCode: 'TOCT-4444',
                verificationUri: 'https://github.com/login/device',
                expiresAt: '2026-12-07T18:15:00.000Z',
            };
            const authorizedState: PublicDeviceSessionState = {
                ...initialState,
                status: 'authorized',
                githubLogin: 'octocat-fast',
            };
            const unsubscribeMock = vi.fn();

            deviceAuthServiceMock.getSessionStatus
                .mockResolvedValueOnce(initialState)
                .mockResolvedValueOnce(authorizedState);
            deviceAuthServiceMock.subscribeSession.mockReturnValue(unsubscribeMock);

            const req = createMockReq({ params: { workspaceId: 'ws-1', sessionId: 'sess-toctou' } });
            const res = createMockRes();

            await controller.streamDeviceEvents(req, res);

            expect(deviceAuthServiceMock.getSessionStatus).toHaveBeenCalledTimes(2);
            expect(res.write).toHaveBeenNthCalledWith(
                1,
                `event: status\ndata: ${JSON.stringify(initialState)}\n\n`
            );
            expect(res.write).toHaveBeenNthCalledWith(
                2,
                `event: status\ndata: ${JSON.stringify(authorizedState)}\n\n`
            );
            expect(unsubscribeMock).toHaveBeenCalledTimes(1);
            expect(res.end).toHaveBeenCalledTimes(1);
        });
    });

    describe('getConnectionStatus e disconnect', () => {
        it('deve retornar 200 com status de conexão do workspace', async () => {
            const connStatus = {
                connected: true,
                githubLogin: 'octocat',
                updatedAt: '2026-12-07T18:00:00.000Z',
            };
            deviceAuthServiceMock.getConnectionStatus.mockResolvedValue(connStatus);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.getConnectionStatus(req, res);

            expect(deviceAuthServiceMock.getConnectionStatus).toHaveBeenCalledWith('ws-1');
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(connStatus);
        });

        it('deve retornar 200 ao desconectar workspace', async () => {
            deviceAuthServiceMock.disconnect.mockResolvedValue(undefined);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controller.disconnect(req, res);

            expect(deviceAuthServiceMock.disconnect).toHaveBeenCalledWith('ws-1');
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith({
                status: 'disconnected',
                workspaceId: 'ws-1',
            });
        });
    });

    describe('disconnect com DisconnectCopilotUseCase', () => {
        let disconnectUseCaseMock: {
            execute: ReturnType<typeof vi.fn>;
        };
        let controllerWithUseCase: CopilotAuthController;

        beforeEach(() => {
            disconnectUseCaseMock = {
                execute: vi.fn(),
            };
            controllerWithUseCase = new CopilotAuthController(
                deviceAuthServiceMock as unknown as GitHubDeviceAuthService,
                disconnectUseCaseMock
            );
        });

        it('deve retornar 200 com fallbackApplied: true e activeLlm quando fallback for aplicado', async () => {
            const expected: DisconnectCopilotResult = {
                status: 'disconnected',
                workspaceId: 'ws-1',
                fallbackApplied: true,
                activeLlm: {
                    provider: 'openai',
                    model: 'gpt-4o-mini',
                },
            };
            disconnectUseCaseMock.execute.mockResolvedValueOnce(expected);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controllerWithUseCase.disconnect(req, res);

            expect(disconnectUseCaseMock.execute).toHaveBeenCalledWith('ws-1');
            expect(deviceAuthServiceMock.disconnect).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(200);
            expect(res.json).toHaveBeenCalledWith(expected);
        });

        it('deve retornar 409 quando CopilotDisconnectConflictError for lançada', async () => {
            const conflictError = new CopilotDisconnectConflictError();
            disconnectUseCaseMock.execute.mockRejectedValueOnce(conflictError);

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controllerWithUseCase.disconnect(req, res);

            expect(res.status).toHaveBeenCalledWith(409);
            expect(res.json).toHaveBeenCalledWith({
                error: conflictError.message,
            });
        });

        it('deve retornar 400 quando InvalidWorkspaceLlmConfigError for lançada', async () => {
            disconnectUseCaseMock.execute.mockRejectedValueOnce(
                new InvalidWorkspaceLlmConfigError('workspaceId is required.')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controllerWithUseCase.disconnect(req, res);

            expect(res.status).toHaveBeenCalledWith(400);
            expect(res.json).toHaveBeenCalledWith({
                error: 'workspaceId is required.',
            });
        });

        it('deve retornar 404 quando WorkspaceNotFoundError for lançada', async () => {
            disconnectUseCaseMock.execute.mockRejectedValueOnce(
                new WorkspaceNotFoundError('Workspace "ws-1" not found.')
            );

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controllerWithUseCase.disconnect(req, res);

            expect(res.status).toHaveBeenCalledWith(404);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Workspace "ws-1" not found.',
            });
        });

        it('deve retornar 500 quando ocorrer erro inesperado', async () => {
            disconnectUseCaseMock.execute.mockRejectedValueOnce(new Error('Redis down'));

            const req = createMockReq({ params: { workspaceId: 'ws-1' } });
            const res = createMockRes();

            await controllerWithUseCase.disconnect(req, res);

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.json).toHaveBeenCalledWith({
                error: 'Failed to disconnect GitHub Copilot.',
            });
        });
    });
});
