# TODO — Fase 13 (Roadmap 6.5): Separação Execução vs. Resolução (`AgentHarness`)

> Checklist operacional de implementação para a refatoração arquitetural do `AgentHarness` (separação entre execução técnica e resolução de domínio).  
> Marque `[x]` conforme cada item for concluído.  
> Roadmap estratégico: [roadmap.md](roadmap.md) | Roadmap técnico: [docs/roadmap.md](docs/roadmap.md)  
> **Branch intermediária:** `feature/harness-separation` (PRs nesta branch executam apenas a suíte de testes no CI)  
> **Fase anterior:** Fase 12 — Webhook e Polling para Chat na Plataforma Web (Concluída ✅)

---

## Fase 1 — Limpeza Incremental de Fronteiras (`feature/harness-phase-1-boundaries`)

**Branch:** `feature/harness-phase-1-boundaries` (base: `feature/harness-separation`)  
**Status:** Concluída ✅

### Sub-Fase 1A: Limpeza de `IAgentHarness`, `AgentDefinition` e `AbortSignal`
- [x] Atualizar `AgentRunStatus` em `src/domain/AgentRun.ts` para incluir `'cancelled' | 'timeout'`
- [x] Remover `EvidenceLedger` e `playbookIds` de `src/domain/ports/IAgentHarness.ts` e introduzir `AgentDefinition`, `signal?: AbortSignal` e `metadata?: Record<string, unknown>`
- [x] Atualizar `src/harness/AgentHarness.ts` para resolver `input.agent` (`AgentDefinition`), tratar `AbortSignal` (`cancelled`) e distinguir `timeout` sem `gracefulDrainExecuted`
- [x] Atualizar `src/usecases/ProcessAgentResponseUseCase.ts` para passar `agent: AgentDefinition` ao `harness.run(...)`
- [x] Atualizar/adicionar testes unitários em `src/usecases/ProcessAgentResponseUseCase.test.ts` e `src/harness/AgentHarness.test.ts`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261208 - limpar contrato IAgentHarness, introduzir AgentDefinition e suporte a AbortSignal`)

### Sub-Fase 1B: Extração de `getToolTargetKey` para estratégia injetável
- [x] Criar `src/domain/ports/IToolDeduplicationStrategy.ts`
- [x] Criar `src/harness/DefaultToolDeduplicationStrategy.ts` (sem chaves hardcoded de domínio/infra)
- [x] Criar `src/domain/workflows/InfrastructureToolDeduplicationStrategy.ts` movendo as heurísticas de `getToolTargetKey`
- [x] Atualizar `src/harness/AgentHarness.ts` e `src/config/container.ts` para injetar `IToolDeduplicationStrategy`
- [x] Criar `src/domain/workflows/InfrastructureToolDeduplicationStrategy.test.ts` e atualizar `src/harness/AgentHarness.test.ts`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261208 - extrair getToolTargetKey para estrategia injetavel de deduplicacao de ferramentas`)

### Sub-Fase 1C: Movimentação de `InvestigationEngine` para `src/domain/workflows/`
- [x] Mover `src/harness/InvestigationEngine.ts` e `src/harness/InvestigationEngine.test.ts` para `src/domain/workflows/`
- [x] Atualizar imports em `src/config/container.ts`, `src/usecases/ProcessAgentResponseUseCase.ts` e suítes de teste
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261208 - mover InvestigationEngine de src/harness para src/domain/workflows`)

### Sub-Fase 1D: Teste Arquitetural de Fronteira & Fechamento da Fase 1
- [x] Criar `src/harness/HarnessBoundary.test.ts` garantindo ausência de imports de `workflows/`, `InvestigationEngine`, `PlaybookRegistry` e `EvidenceLedger` em `src/harness/` e `IAgentHarness.ts`
- [x] Executar validação final (`npm run build`, `npm run test:unit`, `npm run test:integration`) e commitar (`20261208 - adicionar teste arquitetural de fronteira do AgentHarness e concluir Fase 1`)

---

## Fase 2 — Extração da Camada `AgentOrchestration` (`feature/harness-phase-2-orchestration`)

**Branch:** `feature/harness-phase-2-orchestration` (base: `feature/harness-separation`)  
**Depende de:** Fase 1  
**Status:** Concluída ✅

### Sub-Fase 2A: Camada `src/orchestration/` (`IAgentOrchestrator`, `MemoryContextCoordinator` e `AgentOrchestrator`)
- [x] Criar `src/domain/ports/IAgentOrchestrator.ts` com `AgentOrchestrationInput`, `AgentOrchestrationResult` e `IAgentOrchestrator`
- [x] Criar `src/orchestration/MemoryContextCoordinator.ts` encapsulando busca híbrida/vetorial, rerank, `IContextAssembler`, `IShortTermMemory` e promoção assíncrona
- [x] Criar `src/orchestration/AgentOrchestrator.ts` coordenando `InvestigationEngine`, descoberta contextual de ferramentas, `MemoryContextCoordinator`, `IAgentHarness` e pós-processamento (`SessionSummary`)
- [x] Criar testes unitários em `src/orchestration/MemoryContextCoordinator.test.ts` e `src/orchestration/AgentOrchestrator.test.ts`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261208 - criar camada AgentOrchestration com MemoryContextCoordinator e AgentOrchestrator`)

### Sub-Fase 2B: Remoção de Memory 2.0 do `AgentHarness` (Executor Puro)
- [x] Adicionar `preAssembledContext?: boolean` em `src/domain/ports/IAgentHarness.ts`
- [x] Remover dependências de memória (`IMemoryRepository`, `IShortTermMemory`, `IMemoryReranker`, `IEmbeddingProvider`, `IContextAssembler`) de `src/harness/AgentHarness.ts`
- [x] Atualizar `src/config/container.ts`, `src/harness/AgentHarness.test.ts` e testes de integração (`HybridMemoryLifecycle`, `AgentHarness.integration`, etc.)
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261208 - remover acoplamento de Memory 2.0 do AgentHarness tornando-o executor puro`)

### Sub-Fase 2C: Enxugamento de `ProcessAgentResponseUseCase` e atualização do `container.ts`
- [x] Refatorar `src/usecases/ProcessAgentResponseUseCase.ts` para delegar resolução/orquestração ao `IAgentOrchestrator`
- [x] Atualizar `src/config/container.ts` exportando `agentOrchestrator` e injetando-o em `ProcessAgentResponseUse`
- [x] Atualizar `src/usecases/ProcessAgentResponseUseCase.test.ts` e `src/harness/HybridSessionLifecycle.integration.test.ts`
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261208 - delegar resolucao do ProcessAgentResponseUseCase para AgentOrchestrator e atualizar container`)

### Sub-Fase 2D: Testes Arquiteturais de Fronteira & Fechamento da Fase 2
- [x] Expandir `src/harness/HarnessBoundary.test.ts` para proibir dependências de memória em `src/harness/` e validar fronteiras de `src/orchestration/`
- [x] Executar validação final (`npm run build`, `npm run test:unit`, `npm run test:integration`) e commitar (`20261208 - validar fronteiras da camada AgentOrchestration e concluir Fase 2`)

---

## Fase 3 — Padronização de Contratos, Contexto e Observabilidade (`feature/harness-phase-3-contracts`)

**Branch:** `feature/harness-phase-3-contracts` (base: `feature/harness-separation`)  
**Depende de:** Fase 2  
**Status:** Concluída ✅

### Sub-Fase 3A: Padronização de Contratos (`AgentContracts.ts` e `IAgentHarness.ts`)
- [x] Criar `src/domain/contracts/AgentContracts.ts` com `AgentMessage`, `ToolDefinition`, `AgentExecutionContext` e helpers de serialização/normalização
- [x] Atualizar `ToolCallRecord` em `src/domain/AgentRun.ts` com `callId?: string` e `iteration?: number`
- [x] Atualizar `src/domain/ports/IAgentHarness.ts` com `runId`, `correlationId`, `partial`, `messages` e aliases `AgentExecutionRequest` / `AgentExecutionResult`
- [x] Criar `src/domain/contracts/AgentContracts.test.ts` cobrindo serialização/desserialização, ordem de mensagens e `normalizeToolDefinition`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261208 - padronizar contratos AgentMessage, ToolDefinition, AgentExecutionRequest e AgentExecutionResult`)

### Sub-Fase 3B: Propagação de `correlationId` / `runId` e Associação de `callId`
- [x] Atualizar `src/domain/ports/IAgentOrchestrator.ts`, `src/orchestration/MemoryContextCoordinator.ts`, `src/orchestration/AgentOrchestrator.ts` e `src/usecases/ProcessAgentResponseUseCase.ts` para gerar e propagar `correlationId` e `runId`
- [x] Atualizar `src/harness/AgentHarness.ts` para propagar `correlationId`/`runId`, gerar `callId` + `iteration` por tool call e preencher `partial` e `messages`
- [x] Adicionar testes unitários em `src/harness/AgentHarness.test.ts` e `src/orchestration/AgentOrchestrator.test.ts`
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261208 - propagar correlationId e runId ponta a ponta com associacao de callId nas tool calls`)

### Sub-Fase 3C: Separação de Mensagens Técnicas LLM e Evidências de Domínio (`EvidenceLedger`)
- [x] Criar `src/orchestration/ToolEvidenceExtractor.ts` populando `EvidenceLedger` exclusivamente a partir de `ToolCallRecord` bem-sucedidos
- [x] Integrar `evidenceLedger?: EvidenceLedger` em `IAgentOrchestrator`, `AgentOrchestrator` e `ProcessAgentResponseUseCase`
- [x] Criar `src/orchestration/ToolEvidenceExtractor.test.ts` e adicionar cobertura em `AgentOrchestrator.test.ts`
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261208 - separar mensagens tecnicas LLM de evidencias de dominio com ToolEvidenceExtractor`)

### Sub-Fase 3D: Validação de Fronteira de Contratos & Fechamento da Fase 3
- [x] Atualizar `src/harness/HarnessBoundary.test.ts` validando isolamento de `src/domain/contracts/AgentContracts.ts`
- [x] Executar validação final (`npm run build`, `npm run test:unit`, `npm run test:integration`) e commitar (`20261208 - validar fronteira de contratos padronizados e concluir Fase 3`)

---

## Fase 4 — Evolução das Estratégias de Agentes (`feature/harness-phase-4-strategies`)

**Branch:** `feature/harness-phase-4-strategies` (base: `feature/harness-separation`)  
**Depende de:** Fase 3  
**Status:** Concluída ✅

### Sub-Fase 4A: Registro Declarativo de Agentes (`AgentDefinitionRegistry`)
- [x] Criar `src/orchestration/AgentDefinitionRegistry.ts` registrando `support-default`, `sre-investigation`, `incident-triage` e `session-summarizer`
- [x] Integrar `AgentDefinitionRegistry` ao `src/orchestration/AgentOrchestrator.ts`
- [x] Criar testes unitários em `src/orchestration/AgentDefinitionRegistry.test.ts`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261209 - criar AgentDefinitionRegistry com definicoes declarativas de agentes`)

### Sub-Fase 4B: `EvidenceSufficiencyEvaluator` e Evolução do `PlaybookRegistry`
- [x] Adicionar `getByDomain` e `listIds` em `src/domain/workflows/PlaybookRegistry.ts`
- [x] Criar `src/domain/workflows/EvidenceSufficiencyEvaluator.ts` avaliando cobertura e confiança de evidências (`high`, `medium`, `low`, `insufficient`)
- [x] Criar `src/domain/workflows/EvidenceSufficiencyEvaluator.test.ts` e expandir `src/domain/workflows/PlaybookRegistry.test.ts`
- [x] Validar `npm run build` e `npm run test:unit` e commitar (`20261209 - implementar EvidenceSufficiencyEvaluator e evoluir PlaybookRegistry`)

### Sub-Fase 4C: Integração da Suficiência e Especializações no `AgentOrchestrator` + Teste E2E
- [x] Atualizar `src/domain/ports/IAgentOrchestrator.ts` com `agentId?: string` e `evidenceSufficiency?: EvidenceSufficiencyReport`
- [x] Integrar seleção de `agentId` e avaliação de suficiência no `src/orchestration/AgentOrchestrator.ts`
- [x] Criar teste de integração `src/orchestration/AgentStrategies.integration.test.ts` reutilizando um único `AgentHarness` puro
- [x] Validar `npm run build`, `npm run test:unit` e `npm run test:integration` e commitar (`20261209 - integrar EvidenceSufficiencyEvaluator e agentes especializados no AgentOrchestrator`)

### Sub-Fase 4D: Verificação de Intocabilidade do `AgentHarness`, Atualização do Roadmap & Fechamento
- [x] Verificar que `src/harness/AgentHarness.ts` não sofreu nenhuma alteração na Fase 4 (`git diff`)
- [x] Atualizar `roadmap.md` marcando Fase 6.5 como Concluída ✅ e Fase 7 como Próximo Foco
- [x] Executar validação final (`npm run build`, `npm run test:unit`, `npm run test:integration`) e commitar (`20261209 - concluir Fase 4 e atualizar TODO e roadmap com encerramento da Fase 6.5`)

---

## Histórico de Fases Anteriores Concluídas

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
