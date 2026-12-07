# TODO — Fase 13: Login GitHub Copilot Nativo (Device Flow + SSE + Catálogo de Modelos)

> Checklist operacional de implementação para acompanhamento contínuo da Fase 13 (GitHub Copilot OAuth nativo + SSE + Catálogo de Modelos → **v1.4.0**).  
> Marque `[x]` conforme cada item for concluído.  
> Plano de referência: [github-copilot-oauth.md](docs/github-copilot-oauth.md) | Roadmap: [roadmap.md](docs/roadmap.md)  
> Fase anterior: [Fase 12 Concluída](docs/release-notes-web-chat-webhook.md)  

---

## Fase 1: Domínio e Persistência Segura

**Branch:** `feature/github-copilot-oauth`  
**Responsável:** `backend-specialist`  
**Status:** Concluída ✅  

### Implementação
- [x] Atualizar `src/domain/LLMConfig.ts` para incluir `'github-copilot'` em `LLMProviderType` e tornar `apiKey?: string` opcional
- [x] Criar entidade `src/domain/CopilotAuth.ts` (`workspaceId`, `userId`, `githubAccessToken`, `githubLogin`, `createdAt`, `updatedAt`)
- [x] Criar interface `src/domain/ports/ICopilotAuthRepository.ts` (`save`, `findByWorkspaceId`, `deleteByWorkspaceId`, `ensureIndexes`)
- [x] Criar `src/repositories/CopilotAuthRepository.ts` persistindo em `copilot_auths` com criptografia `AESEncryptionService` no contexto HKDF `'copilot'`
- [x] Criar testes unitários em `src/repositories/CopilotAuthRepository.test.ts`

### Verificação
- [x] `npx vitest run src/repositories/CopilotAuthRepository.test.ts` aprovado (1 arquivo, 5 testes)
- [x] `npm run build` compila com 0 erros TypeScript strict

---

## Fase 2: Device Flow no Backend + SSE/Status

**Branch:** `feature/github-copilot-oauth`  
**Responsável:** `backend-specialist`  
**Depende de:** Fase 1  
**Status:** Concluída ✅  

### Implementação
- [x] Criar `src/infrastructure/llm/GitHubDeviceAuthService.ts` com início de Device Flow (`POST https://github.com/login/device/code`), sessão temporária no Redis (`copilot:device:{sessionId}`), polling em background (`authorization_pending`, `slow_down`, `expired_token`, `access_denied`), `EventEmitter` para SSE, isolamento por `workspaceId`, `getConnectionStatus`, `disconnect` e `dispose()`
- [x] Criar `src/controllers/CopilotAuthController.ts` com `authorizeWorkspace`, `startDeviceFlow`, `getDeviceStatus`, `streamDeviceEvents` (SSE com heartbeat e encerramento automático em estado terminal), `getConnectionStatus` e `disconnect`
- [x] Criar `src/api/copilotAuthRouter.ts` protegendo as rotas com `authMiddleware`, `tenantRateLimiter`, `tenantGuard('workspaceId')` e `auditLogger`
- [x] Criar testes unitários em `src/infrastructure/llm/GitHubDeviceAuthService.test.ts` e `src/controllers/CopilotAuthController.test.ts`

### Verificação
- [x] `npx vitest run src/infrastructure/llm/GitHubDeviceAuthService.test.ts src/controllers/CopilotAuthController.test.ts` aprovado (2 arquivos, 20 testes)
- [x] `npm run build` compila com 0 erros TypeScript strict

---

## Fase 3: Token Exchange, `CopilotAdapter`, `LLMFactory` e Catálogo de Modelos

**Branch:** `feature/github-copilot-oauth`  
**Responsável:** `backend-specialist`  
**Depende de:** Fase 2  
**Status:** Concluída ✅  

### Implementação
- [x] Criar `src/infrastructure/llm/CopilotTokenService.ts` (`CopilotNotConnectedError`, `ICopilotTokenProvider`, cache Redis `copilot:token:{workspaceId}` com margem de expiração e troca em `copilot_internal/v2/token`)
- [x] Criar `src/infrastructure/llm/CopilotAdapter.ts` implementando `ILLMProvider` (`providerName = 'github-copilot'`) com SDK OpenAI, headers Copilot, tool calls e 1 retry automático em `401`
- [x] Atualizar `src/infrastructure/llm/LLMFactory.ts` (`configureCopilotTokenService`, `resetCopilotTokenService`, `case 'github-copilot'`) e `src/usecases/ProcessAgentResponseUseCase.ts`
- [x] Criar `src/infrastructure/llm/CopilotModelCatalogService.ts`, `src/controllers/LLMModelsController.ts` e `src/api/llmRouter.ts` (`GET /api/llm/copilot/:workspaceId/models`)
- [x] Registrar dependências, routers (`copilotAuthRouter`, `llmRouter`) e `ensureIndexes` em `src/config/container.ts` e `src/app.ts`
- [x] Criar testes unitários (`CopilotTokenService.test.ts`, `CopilotAdapter.test.ts`, `LLMFactory.test.ts`, `CopilotModelCatalogService.test.ts`, `LLMModelsController.test.ts`)

### Verificação
- [x] Testes unitários da Fase 3 (58 testes nos 6 arquivos), `npm run build` e `npm run test:unit` (95 arquivos, 809 testes) aprovados

---

## Fase 4: Testes de Rota/Integração e Auditoria de Segurança

**Branch:** `feature/github-copilot-oauth`  
**Responsáveis:** `test-engineer` + `security-auditor`  
**Depende de:** Fase 3  
**Status:** Concluída ✅  

### Implementação & Auditoria
- [x] Criar `src/api/copilotAuthRouter.test.ts` (401, 403 cross-tenant e RBAC `Role.VIEWER`, 201 device, 200/404 status, SSE streaming e fechamento em `authorized`, 200 delete)
- [x] Criar `src/api/llmRouter.test.ts` (401, 403 cross-tenant, 200 lista de modelos, 412 não conectado, 502 erro upstream)
- [x] Auditar isolamento multi-tenant, criptografia AES-256-GCM HKDF `'copilot'` e ausência de vazamento de tokens em logs/SSE/respostas HTTP, corrigindo achados High/Medium/Low (`workspaceId` obrigatório em `LLMFactory` e propagado nos workers `EvaluationWorker` e `MemoryPromotionWorker`, `requireRole(Role.ADMIN)` nas rotas mutantes, `authRateLimiter` isolado em `/api/auth/login`, correção TOCTOU no SSE, timeout `AbortSignal` e validação de `apiEndpoint`)
- [x] Executar `python .agents/skills/vulnerability-scanner/scripts/security_scan.py .` e `python .agents/skills/lint-and-validate/scripts/lint_runner.py .`

### Verificação
- [x] `npm run test:unit` (97 arquivos, 829 testes) e `npm run build` aprovados sem regressões

---

## Fase 5: Subversionamento (`v1.4.0`) e Documentação

**Branch:** `feature/github-copilot-oauth`  
**Responsável:** `documentation-writer`  
**Depende de:** Fase 4  
**Status:** Concluída ✅  

### Implementação
- [x] Atualizar versão para `1.4.0` em `package.json` e `package-lock.json` e validar `src/config/version.test.ts`
- [x] Atualizar `.env.example` com `github-copilot` e `GITHUB_COPILOT_CLIENT_ID`
- [x] Atualizar `features.md`, `architecture.md` e `docs/api.md` com os novos provedores, fluxo Device Flow + SSE e contratos HTTP
- [x] Criar release notes em `docs/release-notes-github-copilot-oauth.md`
- [x] Marcar `TODO.md` e `docs/github-copilot-oauth.md` como concluídos e rodar validação final (`npm run build`, `npm run test:unit`)

---

## Definition of Done (Fase 13 — v1.4.0)

- [x] Frontend inicia autorização GitHub Copilot via Device Flow (`POST /api/auth/copilot/:workspaceId/device`) e recebe confirmação em tempo real via SSE (`GET .../events`)
- [x] `githubAccessToken` armazenado criptografado com AES-256-GCM (contexto HKDF `'copilot'`) e bearer token do Copilot cacheado no Redis com renovação automática
- [x] Endpoint `GET /api/llm/copilot/:workspaceId/models` lista modelos disponíveis na conta Copilot autenticada
- [x] `CopilotAdapter` integrado à `LLMFactory` e `ProcessAgentResponseUseCase` para workspaces com `provider: 'github-copilot'`
- [x] Versão elevada para `1.4.0`, documentações (`features.md`, `architecture.md`, `docs/api.md`, `docs/release-notes-github-copilot-oauth.md`) atualizadas e suíte unitária + build 100% aprovados

---

## Histórico de Fases Anteriores Concluídas

<details>
<summary><b>Fase 12: Webhook e Polling para Chat na Plataforma Web — Concluída ✅</b></summary>

- [x] Tarefa 1 (T1): Contrato `IQueueService`, `WebChatAdapter` e `ChatProviderFactory`
- [x] Tarefa 2 (T2): Suporte ao canal `web:` no `ProcessAgentResponseUseCase` e `SessionTimeoutSweeper`
- [x] Tarefa 3 (T3): `WebChatController` (Webhook de Envio + Polling REST)
- [x] Tarefa 4 (T4): `webChatRouter`, `container.ts` e `app.ts`
- [x] Tarefa 5 (T5): Testes de Rota/Integração e Auditoria de Segurança (`87` arquivos, `754` testes aprovados)
- [x] Tarefa 6 (T6): Documentação de API, `architecture.md`, `features.md` e Release Notes
- [x] Documento consolidado: [docs/release-notes-web-chat-webhook.md](docs/release-notes-web-chat-webhook.md)
</details>

<details>
<summary><b>Fase 11: Resiliência contra Timeouts, Anti-Loop Semântico e Síntese Graciosa no AgentHarness — Concluída ✅</b></summary>

- [x] Sub-Fase 11A: Detector de Repetição Semântica & Anti-Loop por Alvo no `AgentHarness`
- [x] Sub-Fase 11B: Síntese Graciosa por Proximidade de Timeout Global (`Graceful Timeout Drain`)
- [x] Sub-Fase 11C: Calibração de Configurações, Documentação de Env & Diretrizes do Prompt
- [x] Sub-Fase 11D: Validação E2E, Testes de Regressão & Documentação
- [x] 100% de testes aprovados (93 arquivos unitários, 10 de integração, 752 testes no total)
- [x] Documento consolidado: [docs/release-notes-harness-timeout-mitigation.md](docs/release-notes-harness-timeout-mitigation.md)
</details>

<details>
<summary><b>Fase 10: Sanitização de Saída MCP & Ancoragem de Hipóteses com Disclaimer — Concluída ✅</b></summary>

- [x] Sub-Fase 10A: Componente de Domínio / Harness `ToolOutputSanitizer`
- [x] Sub-Fase 10B: Integração no `AgentHarness` & Parâmetros de Execução
- [x] Sub-Fase 10C: Protocolo de Incerteza & Hipóteses com Disclaimer no `InvestigationEngine`
- [x] Sub-Fase 10D: Auto-Avaliação, Validação E2E & Documentação
- [x] 100% de testes aprovados (93 arquivos unitários, 725 testes / 10 arquivos de integração, 19 testes)
- [x] Documento consolidado: [docs/release-notes-mcp-output-sanitization.md](docs/release-notes-mcp-output-sanitization.md)
</details>

<details>
<summary><b>Fase 9: Otimização de Iterações e Resiliência Anti-Loop do AgentHarness — Concluída ✅</b></summary>

- [x] Sub-Fase 9A: Parametrização e Política de Execução (`ExecutionPolicy` com `maxIterations=12` e `maxIdenticalToolCalls=2`)
- [x] Sub-Fase 9B: Detector de Estagnação & Trava Anti-Loop no `AgentHarness`
- [x] Sub-Fase 9C: Testes de Regressão, Validação Geral & Documentação
- [x] 100% de testes aprovados (92 arquivos, 712 testes unitários / 10 arquivos de integração, 19 testes)
- [x] Documento consolidado: [docs/release-notes-harness-loop-optimization.md](docs/release-notes-harness-loop-optimization.md)
</details>

<details>
<summary><b>Fase 8: Contabilidade e Gestão de Tokens por Sessão — Concluída ✅</b></summary>

- [x] Sub-Fase 8A: Associação de Sessão em `AgentRun` & Persistência
- [x] Sub-Fase 8B: Ledger de Tokens & Contabilidade em `InvestigationSession`
- [x] Sub-Fase 8C: Propagação de Tokens no `AgentHarness` & `ProcessAgentResponseUseCase`
- [x] Sub-Fase 8D: Exposição de Tokens por Sessão na API & Métricas Prometheus
- [x] Sub-Fase 8E: Testes de Integração E2E, Validação & Documentação
- [x] 100% de testes aprovados (91 arquivos unitários, 690 testes / 10 arquivos de integração, 19 testes)
- [x] Documento consolidado: [docs/phase8-summary.md](docs/phase8-summary.md)
</details>

<details>
<summary><b>Fase 7: Ciclo de Vida Híbrido de Sessão de Investigação — Concluída ✅</b></summary>

- [x] Sub-Fase 7A: Fundação de Domínio (`InvestigationSession` & `SessionStatus`)
- [x] Sub-Fase 7B: Repositório & Persistência MongoDB (`MongoSessionRepository`)
- [x] Sub-Fase 7C: Detecção Semântica & Encerramento Conversacional (`ClosureIntentDetector`)
- [x] Sub-Fase 7D: Sweeper de Inatividade & Background Worker (`SessionTimeoutSweeper`)
- [x] Sub-Fase 7E: Integração E2E, Métricas Prometheus & Documentação
- [x] 100% de testes aprovados (91 arquivos unitários, 629 testes / 10 arquivos de integração, 40 testes)
- [x] Documento consolidado: [docs/phase7-summary.md](docs/phase7-summary.md)
</details>

<details>
<summary><b>Fase 6: Multi-MCP Platform & Governança de Ferramentas — Concluída ✅</b></summary>

- [x] Sub-Fase 6A: Core Composite MCP Client & Namespacing
- [x] Sub-Fase 6B: Configuração Multi-Tenant & Persistência Criptografada
- [x] Sub-Fase 6C: Tool Governance & Política de Risco
- [x] Sub-Fase 6D: Tool Discovery Contextual, Integração E2E & Documentação
- [x] 100% de testes aprovados (82 arquivos, 528 testes)
- [x] Documento consolidado: [docs/phase6-summary.md](docs/phase6-summary.md)
</details>

<details>
<summary><b>Fase 5: Memory 2.0 (Recuperação Híbrida & Ciclo de Vida) — Concluída ✅</b></summary>

- [x] Sub-Fase 5A: Setup da Branch & Fundação de Domínio (Contratos e Entidades Core)
- [x] Sub-Fase 5B: Motor de Recuperação Híbrida & Algoritmo RRF (Reciprocal Rank Fusion)
- [x] Sub-Fase 5C: Contextual Reranker Service & Integração com o Harness
- [x] Sub-Fase 5D: API REST de Governança de Memória (`/api/memories`)
- [x] Sub-Fase 5E: Teste de Integração E2E, Cobertura, Documentação & Fechamento
- [x] 100% de testes aprovados (78 arquivos, 471 testes)
- [x] Documento consolidado: [docs/phase5-summary.md](docs/phase5-summary.md)
</details>
