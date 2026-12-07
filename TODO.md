# TODO — Fase 12: Webhook e Polling para Chat na Plataforma Web

> Checklist operacional de implementação para acompanhamento contínuo da Fase 12 (Web Chat Webhook & Polling REST).  
> Marque `[x]` conforme cada item for concluído.  
> Plano de referência: [web-chat-webhook.md](docs/web-chat-webhook.md) | Roadmap: [roadmap.md](docs/roadmap.md)  
> Fase anterior: [Fase 11 Concluída](docs/release-notes-harness-timeout-mitigation.md)  

---

## Tarefa 1 (T1): Contrato `IQueueService`, `WebChatAdapter` e `ChatProviderFactory`

**Branch:** `feature/web-chat-webhook`  
**Responsável:** `backend-specialist`  
**Status:** Concluída ✅  

### Implementação
- [x] Atualizar `src/domain/ports/IQueueService.ts` para aceitar `'google' | 'slack' | 'web'` em `dispatchMessageProcessing`
- [x] Atualizar assinatura de `source` em `src/infrastructure/queue/BullMQAdapter.ts` (`QStashAdapter.ts` já estava depreciado/vazio)
- [x] Criar `src/infrastructure/chat/WebChatAdapter.ts` implementando `IChatProvider` com persistência defensiva e deduplicação no `ChatRepository`
- [x] Criar testes unitários em `src/infrastructure/chat/WebChatAdapter.test.ts`
- [x] Atualizar `src/infrastructure/chat/ChatProviderFactory.ts` para suportar `source === 'web'` normalizando prefixo `web:`
- [x] Atualizar testes unitários em `src/infrastructure/chat/ChatProviderFactory.test.ts`

### Verificação
- [x] `npx vitest run src/infrastructure/chat/WebChatAdapter.test.ts src/infrastructure/chat/ChatProviderFactory.test.ts src/infrastructure/queue/BullMQAdapter.test.ts` aprovado (3 arquivos, 14 testes)
- [x] `npm run build` compila com 0 erros TypeScript strict

---

## Tarefa 2 (T2): Suporte ao canal `web:` no `ProcessAgentResponseUseCase` e `SessionTimeoutSweeper`

**Branch:** `feature/web-chat-webhook`  
**Responsável:** `backend-specialist`  
**Depende de:** T1  
**Status:** Concluída ✅  

### Implementação
- [x] Atualizar `src/usecases/ProcessAgentResponseUseCase.ts` para extrair `workspaceId` direto quando `spaceId` iniciar com `web:`, mantendo guards cross-tenant e `tenant.isActive`
- [x] Atualizar `src/services/SessionTimeoutSweeper.ts` para reconhecer `threadId` com prefixo `web:` como canal `'web'` e evitar duplicação ao persistir no `ChatRepository`
- [x] Atualizar testes unitários em `src/usecases/ProcessAgentResponseUseCase.test.ts` e `src/services/SessionTimeoutSweeper.test.ts`

### Verificação
- [x] `npm test -- src/usecases/ProcessAgentResponseUseCase.test.ts src/services/SessionTimeoutSweeper.test.ts` aprovado (2 arquivos, 39 testes)
- [x] `npm run build` compila com 0 erros TypeScript strict

---

## Tarefa 3 (T3): `WebChatController` (Webhook de Envio + Polling REST)

**Branch:** `feature/web-chat-webhook`  
**Responsável:** `backend-specialist`  
**Depende de:** T1, T2  
**Status:** Concluída ✅  

### Implementação
- [x] Criar `src/controllers/WebChatController.ts`:
  - [x] `sendMessage`: validar JWT/workspaceId, validar `text`, verificar idempotência (`x-idempotency-key`), gerar/reutilizar `threadId` (`web:<uuid>`) e despachar para `IQueueService` retornando `202`
  - [x] `getMessages`: validar JWT/workspaceId, ler `ChatRepository`, filtrar estritamente `role === 'user' || role === 'assistant'` (ocultando `system`) e suportar `?after=` e `?since=`
- [x] Criar testes unitários em `src/controllers/WebChatController.test.ts`

### Verificação
- [x] `npm test -- src/controllers/WebChatController.test.ts` aprovado (1 arquivo, 15 testes)
- [x] `npm run build` compila com 0 erros TypeScript strict

---

## Tarefa 4 (T4): `webChatRouter`, `container.ts` e `app.ts`

**Branch:** `feature/web-chat-webhook`  
**Responsável:** `backend-specialist`  
**Depende de:** T3  
**Status:** Concluída ✅  

### Implementação
- [x] Criar `src/api/webChatRouter.ts` com rotas protegidas por `authMiddleware`, `tenantRateLimiter`, `tenantGuard('workspaceId')` e `auditLogger`
- [x] Atualizar `src/config/container.ts` passando `chatRepository` ao `ChatProviderFactory` e exportando `webChatController`
- [x] Montar `webChatRouter` sob `/api` em `src/app.ts`

### Verificação
- [x] `npm run build` compila com 0 erros TypeScript strict
- [x] `npm run test:unit` aprovado sem regressões (86 arquivos, 747 testes)

---

## Tarefa 5 (T5): Testes de Rota/Integração e Auditoria de Segurança

**Branch:** `feature/web-chat-webhook`  
**Responsáveis:** `test-engineer` + `security-auditor`  
**Depende de:** T4  
**Status:** Concluída ✅  

### Implementação & Auditoria
- [x] Criar `src/api/webChatRouter.test.ts` cobrindo autenticação (`401`), isolamento multi-tenant (`403`), envio (`202`), polling (`200`, filtros `after`/`since`, omissão de `system`) e fluxo E2E simulado
- [x] Executar auditoria de segurança e validação estática (`security_scan.py` e `lint_runner.py`)

### Verificação
- [x] `npm run test:unit` aprovado (87 arquivos, 754 testes)
- [x] `security_scan.py` sem achados nos novos arquivos do Web Chat (`code_patterns` limpo) e `lint_runner.py` revisado (falhas pré-existentes apenas em mocks antigos fora do escopo)

---

## Tarefa 6 (T6): Documentação de API, Release Notes e Fechamento

**Branch:** `feature/web-chat-webhook`  
**Responsável:** `documentation-writer`  
**Depende de:** T5  
**Status:** Concluída ✅  

### Implementação
- [x] Atualizar `docs/api.md` com contratos de `POST /api/web-chat/messages` e `GET /api/web-chat/:workspaceId/threads/:threadId/messages`
- [x] Criar release notes técnico em `docs/release-notes-web-chat-webhook.md`
- [x] Atualizar `docs/web-chat-webhook.md` marcando Phase X como concluída
- [x] Executar validação final (`npm run build` e `npm run test:unit`)

---

## Definition of Done (Fase 12)

- [x] Plataforma web envia mensagens autenticadas via JWT (`202 Accepted`) e consulta respostas via Polling REST (`200 OK`)
- [x] Isolamento multi-tenant garantido (`401`/`403`) e mensagens `system` nunca expostas ao frontend
- [x] Suíte unitária e build TypeScript strict 100% aprovados
- [x] Release notes publicado em `docs/release-notes-web-chat-webhook.md`

---

## Histórico de Fases Anteriores Concluídas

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
