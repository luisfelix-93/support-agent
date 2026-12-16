# TODO — Roteamento de Protocolos e Elegibilidade de Modelos GitHub Copilot (Opção A)

> Checklist operacional de implementação para corrigir o erro `400 The requested model is not supported` (`code: "model_not_supported"`) no provedor `github-copilot`, endurecendo a elegibilidade no `CopilotModelCatalogService` (`modelPickerEnabled`, `policy.state`, `supported_endpoints`), centralizando os headers do Copilot e adicionando roteamento entre `/chat/completions` e `/responses` (OpenAI Responses API) no `CopilotAdapter`.  
> Marque `[x]` conforme cada item for concluído.  
> Plano técnico detalhado: [docs/copilot-model-routing.md](docs/copilot-model-routing.md)  
> **Branch de desenvolvimento:** `fix/copilot-model-routing`  
> **Fase anterior:** API Unificada de Configuração LLM por Workspace (`github-copilot` & BYOK) (Concluída ✅)

---

## Fase 1 — Headers & Catálogo Elegível do Copilot (`P0`)

**Status:** Concluída ✅

### T1: Centralizar headers do GitHub Copilot (`CopilotHeaders.ts`)
- [x] Criar `src/infrastructure/llm/CopilotHeaders.ts` com versões atualizadas (`Editor-Version`, `Editor-Plugin-Version`, `User-Agent`), suporte a override via `GITHUB_COPILOT_EDITOR_VERSION` / `GITHUB_COPILOT_PLUGIN_VERSION` e helpers incluindo `X-Initiator: 'user' | 'agent'`
- [x] Refatorar `src/infrastructure/llm/CopilotTokenService.ts`, `src/infrastructure/llm/CopilotModelCatalogService.ts` e `src/infrastructure/llm/CopilotAdapter.ts` para reutilizar `CopilotHeaders.ts` (removendo duplicação)
- [x] Validar `npx vitest run src/infrastructure/llm/CopilotTokenService.test.ts`

### T2: Evoluir `CopilotModelCatalogService` (metadados, elegibilidade e lookup)
- [x] Preservar `supportedEndpoints?: string[]` (de `supported_endpoints`) e `policyState?: string` (de `policy.state`) em `CopilotModelSummary`
- [x] Endurecer `isEligibleCopilotModel`: exigir `capabilities.type === 'chat'`, `capabilities.supports.tool_calls === true`, `modelPickerEnabled === true`, `policyState` ausente ou `'enabled'`, e (quando `supportedEndpoints` vier preenchido) conter `/chat/completions` ou `/responses`
- [x] Exportar interface `ICopilotModelCatalog` e implementar `getModelById(workspaceId, modelId): Promise<CopilotModelSummary | null>` reaproveitando o cache Redis
- [x] Atualizar testes em `src/infrastructure/llm/CopilotModelCatalogService.test.ts` e validar `npx vitest run src/infrastructure/llm/CopilotModelCatalogService.test.ts src/usecases/UpdateWorkspaceLlmConfigUseCase.test.ts`

---

## Fase 2 — Estratégias de Execução & Roteamento de Protocolo (`P1`)

**Depende de:** Fase 1  
**Status:** Concluída ✅

### T3: Extrair estratégia `/chat/completions`
- [x] Criar `src/infrastructure/llm/CopilotExecutionStrategy.ts` com contrato `ICopilotExecutionStrategy` e tipo `CopilotEndpointType` (`'/chat/completions' | '/responses'`)
- [x] Extrair lógica de `/chat/completions` do `CopilotAdapter` para `src/infrastructure/llm/CopilotChatCompletionsStrategy.ts`
- [x] Criar testes unitários em `src/infrastructure/llm/CopilotChatCompletionsStrategy.test.ts` e validar `npx vitest run src/infrastructure/llm/CopilotChatCompletionsStrategy.test.ts`

### T4: Implementar estratégia `/responses` (OpenAI Responses API)
- [x] Criar `src/infrastructure/llm/CopilotResponsesStrategy.ts` usando `client.responses.create` (`openai@^6.49.0`), consolidando mensagens `system` em `instructions`, mapeando `user`/`assistant` em `input` e traduzindo `tools` MCP para o formato flat da Responses API
- [x] Mapear retorno `function_call` → `LLMResponse` (`type: 'tool_call'`), `output_text` → `LLMResponse` (`type: 'text'`) e `usage` (`input_tokens`, `output_tokens`, `total_tokens`)
- [x] Criar testes unitários em `src/infrastructure/llm/CopilotResponsesStrategy.test.ts` e validar `npx vitest run src/infrastructure/llm/CopilotResponsesStrategy.test.ts`

### T5: Integrar roteamento de protocolo no `CopilotAdapter`
- [x] Injetar `modelCatalog?: ICopilotModelCatalog` no `CopilotAdapter` e selecionar estratégia com base em `supportedEndpoints` (`/responses` vs `/chat/completions`)
- [x] Implementar fallback defensivo (1 tentativa via `/responses` caso `/chat/completions` retorne `400` com `unsupported_api_for_model`/`model_not_supported` sem metadado prévio de endpoint), mantendo retry único em `401` e `X-Initiator` dinâmico
- [x] Atualizar testes em `src/infrastructure/llm/CopilotAdapter.test.ts` e validar `npx vitest run src/infrastructure/llm/CopilotAdapter.test.ts`

### T6: Conectar `CopilotModelCatalogService` na `LLMFactory` e no `container.ts`
- [x] Adicionar `configureCopilotModelCatalog` / `resetCopilotModelCatalog` e `options.copilotModelCatalog` em `src/infrastructure/llm/LLMFactory.ts`, injetando o catálogo no `CopilotAdapter`
- [x] Registrar `copilotModelCatalogService` na `LLMFactory` em `src/config/container.ts`
- [x] Atualizar testes em `src/infrastructure/llm/LLMFactory.test.ts` e validar `npx vitest run src/infrastructure/llm/LLMFactory.test.ts`

---

## Fase 3 — Observabilidade de Erros LLM (`P2`)

**Depende de:** Fase 2  
**Status:** Concluída ✅

### T7: Enriquecer logs de erro no `AgentHarness` e `CopilotAdapter`
- [x] Incluir `provider: input.llmProvider.providerName` e `model: input.llmProvider.modelName` no `log.error` de `src/harness/AgentHarness.ts`
- [x] Logar `model`, `endpoint` e `code` do erro upstream no `src/infrastructure/llm/CopilotAdapter.ts`
- [x] Validar `npx vitest run src/harness/AgentHarness.test.ts src/infrastructure/llm/CopilotAdapter.test.ts`
- [x] Escrever em `docs/release-notes-copilot-model-routing.md` um Release Notes sobre a correção e implementação de melhorias dessa tarefa.

---

## Fase X — Verificação Final

**Depende de:** Fase 3  
**Status:** Concluída ✅

- [x] Confirmar desenvolvimento em branch dedicada (`fix/copilot-model-routing`)
- [x] Executar `npm run build` sem erros de compilação
- [x] Executar `npm run test:unit` (100% verdes — 113 arquivos / 1049 testes)
- [x] Executar auditoria de segurança (`python .agents/skills/vulnerability-scanner/scripts/security_scan.py .`)
- [x] Validar ponta a ponta (E2E in-process em `llmRouter.test.ts` + `CopilotAdapter.test.ts`): `GET /api/llm/copilot/models` sem modelos `modelPickerEnabled: false` (`kimi-k3-base`, `kimi-k3-copilot`, `albatross`, `hawk-*`) e inferência + tool calling funcionando em `claude-haiku-5.5` (`/chat/completions`) e `gpt-6.1-sol` (`/responses`)
- [x] Marcar `PHASE X COMPLETE` em [docs/copilot-model-routing.md](docs/copilot-model-routing.md)

---

## Histórico de Fases Anteriores Concluídas

<details>
<summary><b>API Unificada de Configuração LLM por Workspace (github-copilot & BYOK) — Concluída ✅</b></summary>

- [x] Fase 1 — Domínio e Persistência Segura (`LLMConfig`, `Tenant.fallbackLlmConfig`, criptografia/mascaramento AES-256-GCM e `updateLlmConfig` atômico no `TenantRepository`)
- [x] Fase 2 — Catálogo Elegível do Copilot (`isEligibleCopilotModel` para `chat` + `tool_calls` e cache curto no Redis em `CopilotModelCatalogService`)
- [x] Fase 3 — Casos de Uso & Fallback Automático (`GetWorkspaceLlmConfigUseCase`, `UpdateWorkspaceLlmConfigUseCase`, `DisconnectCopilotUseCase` com `409 Conflict` e restauração automática de fallback)
- [x] Fase 4 — Camada HTTP, RBAC `Role.ADMIN`, DI no `container.ts`/`app.ts`, validação dos workers e documentação em `docs/api.md`
- [x] Fase X — Build, testes unitários/E2E HTTP, auditorias de segurança/API e fechamento
- [x] Documentos consolidados: [docs/workspace-llm-config.md](docs/workspace-llm-config.md) | [docs/release-notes-workspace-llm-config.md](docs/release-notes-workspace-llm-config.md)
</details>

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
