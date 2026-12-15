import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import webhookRouter from './api/webhookRouter.js';
import authRouter from './api/authRouter.js';
import onboardingRouter from './api/onboardingRouter.js';
import slackRouter from './api/slackRouter.js';
import chatConfigRouter from './api/chatConfigRouter.js';
import evaluationRouter from './api/evaluationRouter.js';
import agentRunRouter from './api/agentRunRouter.js';
import memoryRouter from './api/memoryRouter.js';
import webChatRouter from './api/webChatRouter.js';
import { createCopilotAuthRouter } from './api/copilotAuthRouter.js';
import { createLlmRouter } from './api/llmRouter.js';
import { apiRateLimiter, authRateLimiter } from './api/middlewares/rateLimiter.js';
import { metricsHandler, metricsMiddleware } from './config/metrics.js';

const app = express();

// Configura o Express para confiar em exatamente 1 proxy (Traefik/Ingress) na cadeia.
// Usar `true` é rejeitado pelo express-rate-limit v7+ (ERR_ERL_PERMISSIVE_TRUST_PROXY).
app.set('trust proxy', 1);

// ─── Middlewares Globais ─────────────────────────────
app.use(helmet());
app.use(cors());

// Coleta métricas HTTP (duração e volume) de todas as requisições.
// Registrado antes do rate limiter para medir também requests bloqueados.
app.use(metricsMiddleware);

// Captura o raw body para a verificação de assinatura do Slack (HMAC-SHA256).
// O campo `rawBody` fica disponível em req como propriedade adicional.
app.use(
    express.json({
        verify: (req: Request & { rawBody?: string }, _res, buf) => {
            req.rawBody = buf.toString('utf-8');
        },
    })
);

import {
    healthChecker,
    copilotAuthController,
    llmModelsController,
    workspaceLlmConfigController,
} from './config/container.js';

// ─── Health Checks ───────────────────────────────────
// Liveness probe (rápido, sem dependências externas)
app.get('/api/health', (_req, res) => {
    res.status(200).json({
        status: 'ok',
        timestamp: new Date().toISOString()
    });
});

// Readiness probe (verifica integridade de MongoDB e Redis)
app.get('/api/health/ready', async (_req, res) => {
    const result = await healthChecker.checkReadiness();
    const statusCode = result.status === 'ready' ? 200 : 503;
    res.status(statusCode).json({
        ...result,
        timestamp: new Date().toISOString()
    });
});

// ─── Métricas Prometheus ─────────────────────────────
// Fora do prefixo /api: não passa pelo rate limiter.
// Se METRICS_TOKEN estiver definido, exige Authorization: Bearer <token>.
app.get('/metrics', metricsHandler);

// ─── Rate Limiting ───────────────────────────────────
// Limite estrito para login e onboarding
app.use('/api/auth/login', authRateLimiter);
app.use('/api/onboarding', authRateLimiter);

// Limite geral para todas as outras rotas da API
app.use('/api', apiRateLimiter);

// ─── Rotas da API ────────────────────────────────────
app.use('/api', webhookRouter);
app.use('/api', authRouter);
app.use('/api', onboardingRouter);
app.use('/api', slackRouter);
app.use('/api', chatConfigRouter);
app.use('/api', evaluationRouter);
app.use('/api', agentRunRouter);
app.use('/api', memoryRouter);
app.use('/api', webChatRouter);
app.use('/api', createCopilotAuthRouter(copilotAuthController));
app.use('/api', createLlmRouter(llmModelsController, workspaceLlmConfigController));

// ─── Global Error Handler ────────────────────────────
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (
        err instanceof SyntaxError &&
        (err as { type?: string; status?: number }).type === 'entity.parse.failed'
    ) {
        return res.status(400).json({ error: 'Invalid JSON payload.' });
    }
    return res.status(500).json({ error: 'Internal server error.' });
});

export default app;

