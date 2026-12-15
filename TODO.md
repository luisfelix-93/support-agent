# TODO — API Unificada de Configuração LLM por Workspace (`github-copilot` & BYOK)

> Checklist operacional de implementação para consulta e atualização dinâmica da configuração LLM do workspace (`GET` / `PATCH /api/llm/:workspaceId/config`), elegibilidade estrita de modelos GitHub Copilot (`capabilities.type === 'chat'` e `capabilities.supports.tool_calls === true`), preservação criptografada de `fallbackLlmConfig` com fallback automático na desconexão e controle RBAC `Role.ADMIN`.  
> Marque `[x]` conforme cada item for concluído.  
> Plano técnico detalhado: [docs/workspace-llm-config.md](docs/workspace-llm-config.md) | Documentação da API: [docs/api.md](docs/api.md)  
> **Branch de desenvolvimento:** `feat/workspace-llm-config` (base: `dev`)  
> **Fase anterior:** Fase 13 (Roadmap 6.5) — Separação Execução vs. Resolução (`AgentHarness`) (Concluída ✅)

---

## Fase 1 — Domínio e Persistência Segura

**Status:** Concluída ✅

### T1.1: Contratos de Domínio (`LLMConfig`, `Tenant`, `ITenantRepository`)
- [x] Exportar `VALID_LLM_PROVIDERS` e type guard `isValidLLMProvider` em `src/domain/LLMConfig.ts`
- [x] Adicionar propriedade opcional `fallbackLlmConfig?: LLMConfig` em `src/domain/Tenant.ts`
- [x] Adicionar `updateLlmConfig(workspaceId: string, llmConfig: LLMConfig, fallbackLlmConfig?: LLMConfig | null): Promise<boolean>` em `src/domain/ports/ITenantRepository.ts`
- [x] Validar `npm run build` sem erros de tipo

### T1.2: Criptografia, Mascaramento e `updateLlmConfig` no `TenantRepository`
- [x] Implementar criptografia/descriptografia AES-256-GCM (contexto HKDF `'llm'`) para `llmConfig.apiKey` e `fallbackLlmConfig.apiKey` em `src/repositories/TenantRepository.ts`, mantendo retrocompatibilidade para chaves legadas em texto plano
- [x] Mascarar `llmConfig.apiKey` e `fallbackLlmConfig.apiKey` em `findByWorkspaceIdSafe`
- [x] Implementar `updateLlmConfig` atômico via `$set`/`$unset` preservando `mcpConfig` e `mcpServers`
- [x] Atualizar/adicionar testes unitários em `src/repositories/TenantRepository.test.ts` e validar `npx vitest run src/repositories/TenantRepository.test.ts`

---

## Fase 2 — Catálogo Elegível do Copilot (`P0`)

**Depende de:** Nenhuma (paralelizável com Fase 1)  
**Status:** Concluída ✅

### T2.1: Filtro Estrito (`chat` + `tool_calls`) e Cache Curto no Redis
- [x] Criar helper `isEligibleCopilotModel` exigindo `capabilities.type === 'chat'` e `capabilities.supports.tool_calls === true` em `src/infrastructure/llm/CopilotModelCatalogService.ts`
- [x] Filtrar `listModels(workspaceId)` para retornar apenas modelos elegíveis
- [x] Adicionar cache opcional curto no Redis (`copilot:models:{workspaceId}`, TTL `60s`) e método `invalidateCache(workspaceId)` (injetando Redis no `src/config/container.ts`)
- [x] Atualizar/adicionar testes unitários em `src/infrastructure/llm/CopilotModelCatalogService.test.ts` e validar `npx vitest run src/infrastructure/llm/CopilotModelCatalogService.test.ts`

---

## Fase 3 — Casos de Uso & Fallback Automático (`P0` + `P1`)

**Depende de:** Fase 1 e Fase 2  
**Status:** Concluída ✅

### T3.1: `GetWorkspaceLlmConfigUseCase`
- [x] Criar `src/usecases/GetWorkspaceLlmConfigUseCase.ts` retornando DTO seguro (`provider`, `model`, `hasApiKey`, `maskedApiKey`, `fallbackLlmConfig` resumido e `copilotConnected`) sem expor chaves reais
- [x] Criar testes unitários em `src/usecases/GetWorkspaceLlmConfigUseCase.test.ts` cobrindo BYOK, Copilot + fallback e tenant inexistente (`404`)

### T3.2: `UpdateWorkspaceLlmConfigUseCase`
- [x] Criar `src/usecases/UpdateWorkspaceLlmConfigUseCase.ts` validando `provider` e `model`
- [x] Implementar regra Copilot: exigir conexão (`412`), validar `model` na lista elegível (`400` se ausente/inelegível) e preservar `tenant.llmConfig` anterior em `fallbackLlmConfig` somente quando o provedor anterior não for `'github-copilot'`
- [x] Implementar regra BYOK: exigir `apiKey` ou reaproveitar chave salva do mesmo provedor (ou do `fallbackLlmConfig` ao retornar do Copilot), limpando `fallbackLlmConfig` ao sair do Copilot
- [x] Criar testes unitários em `src/usecases/UpdateWorkspaceLlmConfigUseCase.test.ts` cobrindo BYOK→Copilot, Copilot→Copilot preservando fallback, Copilot→BYOK, modelos inelegíveis (`400`), desconectado (`412`) e tenant inexistente (`404`)

### T3.3: `DisconnectCopilotUseCase`
- [x] Criar `src/usecases/DisconnectCopilotUseCase.ts` com erro tipado `CopilotDisconnectConflictError` (`409 Conflict`) quando ativo em `'github-copilot'` sem `fallbackLlmConfig`
- [x] Implementar desconexão + `catalogService.invalidateCache(workspaceId)` + restauração automática de `fallbackLlmConfig` para `llmConfig` (limpando `fallbackLlmConfig`) quando aplicável
- [x] Criar testes unitários em `src/usecases/DisconnectCopilotUseCase.test.ts` cobrindo `409` sem fallback, fallback automático aplicado e desconexão com outro provedor ativo

---

## Fase 4 — Camada HTTP, RBAC, DI e Documentação (`P1` + `P2`)

**Depende de:** Fase 3  
**Status:** Concluída ✅

### T4.1: Controllers, Rotas com RBAC `Role.ADMIN` e Wiring no Container
- [x] Criar `src/controllers/WorkspaceLlmConfigController.ts` para `GET` e `PATCH /api/llm/:workspaceId/config`
- [x] Atualizar `src/controllers/CopilotAuthController.ts` para delegar `disconnect` ao `DisconnectCopilotUseCase` e mapear `CopilotDisconnectConflictError` para `409 Conflict`
- [x] Atualizar `src/api/llmRouter.ts` registrando `GET /llm/:workspaceId/config` e `PATCH /llm/:workspaceId/config` (com `authMiddleware`, `tenantRateLimiter`, `tenantGuard('workspaceId')`, `requireRole(Role.ADMIN)` no `PATCH` e `auditLogger`)
- [x] Atualizar `src/config/container.ts` e `src/app.ts` com o wiring das novas dependências
- [x] Criar/atualizar testes em `WorkspaceLlmConfigController.test.ts`, `CopilotAuthController.test.ts`, `src/api/llmRouter.test.ts` (incluindo `403` para `Role.OPERATOR` no `PATCH`) e `src/api/copilotAuthRouter.test.ts`

### T4.2: Validação dos Workers (`P2`) e Atualização de `docs/api.md`
- [x] Validar via testes que `ProcessAgentResponseUse`, `MemoryPromotionWorker` e `EvaluationWorker` consomem imediatamente o `tenant.llmConfig` atualizado com `{ workspaceId }`
- [x] Atualizar `docs/api.md` documentando `GET /api/llm/:workspaceId/config`, `PATCH /api/llm/:workspaceId/config`, o filtro de elegibilidade em `GET /api/llm/copilot/:workspaceId/models` e o comportamento `409`/fallback em `DELETE /api/auth/copilot/:workspaceId`

---

## Fase X — Verificação Final

**Depende de:** Fase 4  
**Status:** Concluída ✅

- [x] Executar `npm run build` e `npm run test:unit` (100% verdes)
- [x] Executar auditoria de segurança (`python .agents/skills/vulnerability-scanner/scripts/security_scan.py .`) e validação de API (`python .agents/skills/api-patterns/scripts/api_validator.py .`)
- [x] Executar validação ponta a ponta (suíte E2E HTTP in-process em `llmRouter.test.ts`/`copilotAuthRouter.test.ts` + testes dos workers): Device Flow → `GET /models` (só `chat` + `tool_calls: true`) → `PATCH /config` (`403` como `operator`, `200` como `admin`) → consumo nos workers → `DELETE /auth/copilot/:workspaceId` confirmando fallback automático (e `409` sem fallback)
- [x] Atualizar status final em `docs/workspace-llm-config.md` (`PHASE X COMPLETE`)
- [x] Escrever um release notes em `docs\release-notes-workspace-llm-config.md`

---

## Histórico de Fases Anteriores Concluídas

<details>
<summary><b>Fase 13 (Roadmap 6.5): Separação Execução vs. Resolução (AgentHarness) — Concluída ✅</b></summary>

- [x] Fase 1 — Limpeza Incremental de Fronteiras (`IAgentHarness`, `AgentDefinition`, `AbortSignal`, `IToolDeduplicationStrategy`, `InvestigationEngine` em `src/domain/workflows/`, `HarnessBoundary.test.ts`)
- [x] Fase 2 — Extração da Camada `AgentOrchestration` (`IAgentOrchestrator`, `MemoryContextCoordinator`, `AgentOrchestrator`, remoção de Memory 2.0 do `AgentHarness`, enxugamento de `ProcessAgentResponseUseCase`)
- [x] Fase 3 — Padronização de Contratos, Contexto e Observabilidade (`AgentContracts.ts`, propagação de `correlationId`/`runId`/`callId`, `ToolEvidenceExtractor`)
- [x] Fase 4 — Evolução das Estratégias de Agentes (`AgentDefinitionRegistry`, `EvidenceSufficiencyEvaluator`, `AgentStrategies.integration.test.ts`, intocabilidade do `AgentHarness`)
- [x] Documento consolidado: [docs/release-notes-harness-separation.md](docs/release-notes-harness-separation.md)
</details>

<details>
<summary><b>Fase 12: Webhook e Polling para Chat na Plataforma Web — Concluída ✅</b></summary>

- [x] Tarefa 1 (T1): Contrato `IQueueService`, `WebChatAdapter` e `ChatProviderFactory`
- [x] Tarefa 2 (T2): Suporte ao canal `web:` no `ProcessAgentResponseUseCase` e `SessionTimeoutSweeper`
- [x] Tarefa 3 (T3): `WebChatController` (Webhook de Envio + Polling REST)
- [x] Tarefa 4 (T4): `webChatRouter`, `container.ts` e `app.ts`
- [x] Tarefa 5 (T5): Testes de Rota/Integração e Auditoria de Segurança
- [x] Tarefa 6 (T6): Documentação de API, Release Notes e Fechamento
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
