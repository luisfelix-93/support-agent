# Support Agent — Roadmap de Desenvolvimento

> Roadmap estratégico para evolução do **Support Agent** de um agente de suporte técnico para uma plataforma de **AI Support / AI Operations**, com foco em confiabilidade, observabilidade, avaliação contínua e autonomia controlada.

---

## Visão Geral

O Support Agent já possui uma fundação técnica robusta e validada em produção:

- **Agent Harness**: Runtime desacoplado com loop iterativo LLM ↔ MCP e políticas de execução.
- **Memória Híbrida**: Short-Term Memory no Redis e Long-Term Memory semântica vetorial no MongoDB (1536d / OpenAI embeddings) com promoção assíncrona no BullMQ.
- **Múltiplos Provedores LLM**: OpenAI, Anthropic Claude, DeepSeek e Google Gemini com parametrização dinâmica por tenant.
- **Integração MCP**: Protocolo JSON-RPC 2.0 para execução dinâmica de ferramentas com Circuit Breaker e timeouts.
- **Omnichannel**: Conectores para Slack e Google Chat multi-tenant com verificação criptográfica.
- **Observabilidade**: Métricas Prometheus (`/metrics`), logs JSON estruturados com Pino / Grafana Loki e tracing distribuído OpenTelemetry / Grafana Tempo.
- **Segurança**: Autenticação JWT, API Keys por tenant, RBAC (`admin`, `operator`, `viewer`), senhas seguras (Argon2id/bcrypt) e criptografia AES-256-GCM para segredos em repouso.

---

## Diagrama de Fases

```text
                         ESTADO ATUAL
                              │
                              ▼
                    ┌───────────────────┐
                    │ 1. HARDENING      │  ✅ Concluída
                    │ Segurança         │
                    │ Reliability       │
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 2. EVALUATION     │  ✅ Concluída
                    │ Medir qualidade    │
                    │ do Agent          │
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 3. AGENT RUNS     │  ✅ Concluída
                    │ Cost & Analytics  │
                    │ Telemetria total  │
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 4. SUPPORT        │  ✅ Concluída
                    │ WORKFLOWS         │  (Investigação
                    │ Produto           │   especializada)
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 5. MEMORY 2.0     │  ✅ Concluída
                    │ Contexto híbrido  │
                    │ e ciclo de vida   │
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 6. MCP PLATFORM   │  ✅ Concluída
                    │ Multi-MCP,        │  (Isolamento, Governança,
                    │ Namespacing & CB) │   Tool Discovery)
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 6.5. HARNESS      │  ✅ Concluída
                    │ ARCHITECTURE      │  (Execução vs. Resolução,
                    │                   │   AgentOrchestration)
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ 7. CONTROL PLANE  │  🔄 Próximo Foco
                    │ Dashboard web,    │
                    │ gestão e métricas │
                    └─────────┬─────────┘
                              ▼
                    ┌───────────────────┐
                    │ FUTURE            │  🔵 Long Term
                    │ Assisted &        │
                    │ Auto-Remediation  │
                    └───────────────────┘
```

---

# Fases Concluídas

## Fase 1 — Production Hardening
**Prioridade: 🔴 P0** | **Status: ✅ Concluída**

Garantir que a fundação do agente seja resiliente, tolerante a falhas e protegida contra vulnerabilidades:

- **Segurança e Acesso**:
  - [x] Autenticação em todos os endpoints REST (JWT e API Key).
  - [x] Autorização baseada em papéis (RBAC: `admin`, `operator`, `viewer`).
  - [x] Isolamento estrito de dados e memória por `tenantId` e `workspaceId`.
  - [x] Criptografia de credenciais e tokens em repouso com AES-256-GCM.
  - [x] Migração de hashing de senhas para algoritmos fortes com salt (Argon2id/bcrypt).
  - [x] Auditoria de operações administrativas.
- **Confiabilidade e Resiliência**:
  - [x] Idempotência com cache Redis para webhooks de chat e processamento de jobs.
  - [x] Políticas de retry com exponential backoff para requisições externas.
  - [x] Circuit breaker para chamadas de ferramentas MCP.
  - [x] Timeouts defensivos por integração e iteração.
  - [x] Graceful shutdown no encerramento de processos e workers.
  - [x] Health checks de liveness e readiness (`/health`).
  - [x] Rate limiting por tenant.

---

## Fase 2 — Agent Evaluation
**Prioridade: 🔴 P0** | **Status: ✅ Concluída**

Mensuração contínua e automatizada da qualidade e precisão das respostas do agente:

- **Métricas e Avaliação Analítica**:
  - [x] Pipeline assíncrono de auto-avaliação via fila BullMQ (`agent-evaluation`).
  - [x] Prompt avaliador (*LLM Judge*) comparando entrada, contexto e resposta final.
  - [x] Cálculo de pontuação composta ponderada (0 a 1.0):
    - Answer Correctness (40%)
    - Tool Selection Accuracy (25%)
    - Context Relevance (15%)
    - Hallucination Freedom (10%)
    - Memory Usefulness (10%)
  - [x] Exportação de métricas de qualidade via Gauges do Prometheus.
- **Detecção de Regressão**:
  - [x] Agregação de notas por versão de prompt e código (`AggregationService`).
  - [x] Comparação histórica e detecção automatizada de regressões em novos deploys.
  - [x] Endpoints REST administrativos protegidos com RBAC para consulta de avaliações.

---

## Fase 3 — Agent Runs, Cost & Analytics
**Prioridade: 🔴 P0** | **Status: ✅ Concluída**

Transformação de cada ciclo do agente em uma unidade observável, mensurável e auditável financeiramente:

- **Entidade `AgentRun` Persistente**:
  - [x] Armazenamento no MongoDB com `runId`, `tenantId`, `workspaceId`, `threadId`, `input`, `status`, `durationMs`, iterações e resposta final.
  - [x] Rastreamento de chamadas MCP: ferramenta executada, duração, argumentos, resultado e erros.
  - [x] Rastreamento de chamadas LLM: provedor, modelo, input tokens, output tokens, total de tokens e latência.
- **Rastreamento Financeiro de Custos**:
  - [x] Tabela de preços por milhão de tokens por provedor/modelo.
  - [x] Cálculo exato do custo em USD por execução.
- **API REST de Analytics (`/api/agent-runs`)**:
  - [x] Consulta individual por `runId` e listagem paginada com múltiplos filtros.
  - [x] Agregação financeira de custos e volume por tenant.
  - [x] Relatório analítico de ferramentas mais utilizadas, erros e latência por MCP.
  - [x] Métricas de volume de tokens e custos por provedor/modelo LLM.

---

## Fase 4 — Support Workflows (Investigação Especializada)
**Prioridade: 🔴 P1** | **Status: ✅ Concluída**

Evolução do Support Agent de um bot de perguntas e respostas para um **investigador autônomo de incidentes de TI**, combinando um **Core SRE Investigation Engine** com **Playbooks Modulares Conectáveis**:

- **Core de Investigação SRE**:
  - [x] Motor de triagem universal de sintomas operacionais (`InvestigationEngine`).
  - [x] Protocolo de investigação SRE (*Triagem ➔ Hipótese ➔ Coleta de Evidências ➔ Correlação Cruzada ➔ Causa Raiz / RCA ➔ Session Summary*).
  - [x] Não-invasividade: perguntas comuns de suporte são atendidas sem overhead de protocolos de incidente (`NonIncidentConversation`).
- **Playbooks de Domínio Entregues**:
  - [x] **Investigação de Erro em API (`ApiErrorPlaybook`)**: Identificação de serviços, consulta de logs no Grafana Loki, correlação com taxas de erro HTTP 5xx no Prometheus e apontamento de timestamps de início.
  - [x] **Investigação de Alta Latência (`LatencyTracePlaybook`)**: Percentis de latência p95/p99 no Prometheus, análise de traces distribuídos no Grafana Tempo para isolamento de spans gargalos e correlação com deploys.
  - [x] **Investigação de Kubernetes (`KubernetesPlaybook`)**: Diagnóstico de pods em `CrashLoopBackOff`, eventos de `OOMKilled` (Exit Code 137), histórico de restarts e limites de CPU/Memória.
  - [x] **Investigação de Banco de Dados (`DatabasePlaybook`)**: Mapeamento de esgotamento de pool de conexões (HikariCP), consultas ativas lentas (*slow queries*) e contenção por *locks*.
  - [x] **Investigação Cruzada (Cross-Domain)**: Orquestração cooperativa entre múltiplos playbooks (ex: erro 500 decorrente de timeout de conexão no banco de dados).
- **Evidências & Relatórios Executivos**:
  - [x] Caderno de Evidências (`EvidenceLedger`) para agregação de logs, métricas, traces, eventos e estado do cluster.
  - [x] Resumo Executivo de Sessão (`SessionSummary`): Resumo estruturado ao final da investigação (problema, evidências, causa raiz fundamentada, recomendações e `runId`).

---

## Fase 5 — Memory 2.0 (Recuperação Híbrida & Ciclo de Vida)
**Prioridade: 🔴 P0** | **Status: ✅ Concluída**

Evolução do subsistema de memória corporativa para garantir recuperação de precisão cirúrgica de termos operacionais, governança e expiração automática:

- **Motor de Recuperação Híbrida & RRF**:
  - [x] Algoritmo puro de Reciprocal Rank Fusion (`ReciprocalRankFusion`, $k=60$) combinando rankings vetoriais e textuais com pesos configuráveis ($w_{text}=1.2$, $w_{vector}=1.0$) e ponderação por importância da memória.
  - [x] Criação de índices MongoDB nativos: Text Search (`content` e `tags` com peso 5:1), TTL index em `expiresAt` (`expireAfterSeconds: 0`) e índice composto multi-tenant (`tenantId`, `workspaceId`, `status`, `createdAt`).
  - [x] Método `searchHybrid` com fallback transparente a expressões regulares (`$regex`) para garantia de resiliência.
- **Contextual Memory Reranker & Harness**:
  - [x] `ContextualMemoryReranker` com detecção de termos operacionais (códigos HTTP, constantes de erro `ERR_*`, slugs de pods/serviços), bonificação de correspondência exata e decaimento exponencial de recência (~35 dias).
  - [x] Integração no `AgentHarness` e injeção formatada de memórias com tags contextuais e tipos (`[INCIDENT]`, `[tags: ...]`) via `ContextAssembler`.
  - [x] Extração aprimorada no `LLMMemoryExtractor` com atribuição de `confidenceScore`, `tags` e cálculo automático de TTL baseado na categoria da memória (`incident` 30d, `resolution` 90d, `fact` permanente).
- **Máquina de Estados de Ciclo de Vida**:
  - [x] Estados formais: `candidate` $\to$ `validated` $\to$ `active` $\to$ `updated` $\to$ `expired`.
  - [x] Validação estrita de transições com `MemoryLifecycle.canTransition`.
  - [x] Atribuição inicial baseada em limiar de confiança ($\ge 0.8 \to \text{active}$, $< 0.8 \to \text{candidate}$).
  - [x] Métodos de repositório para expiração: `findExpired` e `purgeExpired`.
- **API REST de Governança de Memória (`/api/memories`)**:
  - [x] `GET /api/memories`: Listagem paginada multi-tenant com filtros por status, tipo e tag (`viewer`, `operator`, `admin`).
  - [x] `POST /api/memories/search`: Endpoint operacional de teste de busca híbrida (`viewer`, `operator`, `admin`).
  - [x] `GET /api/memories/candidates`: Fila de memórias candidatas pendentes de curadoria (`operator`, `admin`).
  - [x] `PATCH /api/memories/:id/status`: Transição de status com validação de máquina de estados e auditoria (`operator`, `admin`).
  - [x] `PUT /api/memories/:id`: Edição de conteúdo, importância e tags (`operator`, `admin`).
  - [x] `DELETE /api/memories/:id`: Exclusão definitiva de memórias obsoletas (`admin`).
  - [x] Proteção completa com autenticação JWT, rate limiting por tenant e audit logger.

---

## Fase 6 — Multi-MCP Platform & Governança de Ferramentas
**Prioridade: 🔴 P0** | **Status: ✅ Concluída**

Transformação da camada MCP de uma conexão ponto-a-ponto isolada em uma plataforma Multi-MCP extensível, resiliente e segura:

- **Composite MCP Client & Namespacing Transparente (Sub-Fase 6A)**:
  - [x] Agregação unificada de múltiplos servidores MCP sob a interface `IMCPClient`.
  - [x] Namespacing determinístico `<serverId>__<toolName>` para evitar colisões entre ferramentas de diferentes servidores.
  - [x] Roteamento e prefix stripping transparente: entrega `ToolCall` limpo ao adaptador do servidor de destino.
  - [x] Inicialização paralela resiliente com `Promise.allSettled` e tolerância a falhas parciais (servidores instáveis não bloqueiam os saudáveis).
  - [x] Circuit Breaker isolado por servidor MCP: estado de resiliência independente para cada endpoint.
- **Configuração Multi-Tenant & Persistência Criptografada (Sub-Fase 6B)**:
  - [x] Extensão da entidade `Tenant` com suporte a array de `mcpServers?: MCPServerConfig[]` com retrocompatibilidade automática com o modelo legado.
  - [x] Criptografia AES-256-GCM em repouso de `apiKey` por servidor no `TenantRepository`.
  - [x] Mascaramento de segurança (`maskApiKey`) para respostas de API (`GET /api/onboarding/tenants`).
  - [x] Validação rigorosa no `RegisterTenantUseCase` e `OnboardingController` (unicidade de IDs, URLs HTTP/HTTPS válidas, sanitização).
- **Tool Governance & Política de Risco (Sub-Fase 6C)**:
  - [x] Classificação de risco em 4 níveis: `READ_ONLY`, `LOW_RISK`, `HIGH_RISK`, `FORBIDDEN`.
  - [x] `ToolGovernanceService`: categorização semântica por regex (`get_*`, `list_*`, `query_*` $\to$ `READ_ONLY`; `delete_*`, `drop_*`, `kill_*` $\to$ `FORBIDDEN`).
  - [x] Suporte a regras personalizadas com wildcards glob (`*`) e overrides por tenant.
  - [x] Interceptação preventiva antes do despacho da ferramenta, bloqueando chamadas destrutivas ou não autorizadas sem crashar o loop agentic.
- **Tool Discovery Contextual & Integração E2E (Sub-Fase 6D)**:
  - [x] Integração no `ProcessAgentResponseUseCase` e `container.ts` com cache inteligente por tenant.
  - [x] Injeção de `ToolFilterOptions` (`domains`, `playbookIds`) alimentado pelo `InvestigationEngine`, entregando apenas as ferramentas pertinentes ao domínio investigativo ativo.
  - [x] Teste de integração E2E `MultiMCPInvestigation.integration.test.ts` cobrindo roteamento cross-server (`k8s` + `observability`), isolamento de falhas, bloqueio de comandos destrutivos e síntese no `SessionSummary`.

---

---

## Fase 6.5 — Separação Execução vs. Resolução (`AgentHarness`)
**Prioridade: 🔴 P1** | **Status: ✅ Concluída**

Refatoração arquitetural incremental (detalhada em [docs/roadmap.md](docs/roadmap.md)) para desacoplar o mecanismo técnico de execução (`AgentHarness`) da estratégia de resolução de domínio (`AgentOrchestration`):

- **Etapa 1 — Limpeza Incremental de Fronteiras**:
  - [x] Limpar `IAgentHarness` removendo vazamentos de domínio (`EvidenceLedger`, `playbookIds`) e introduzindo `AgentDefinition` explícito + suporte a `AbortSignal` / cancelamento.
  - [x] Extrair heurísticas de domínio/infra (`getToolTargetKey`) de `AgentHarness` para uma estratégia injetável de deduplicação.
  - [x] Mover `InvestigationEngine` de `src/harness/` para `src/domain/workflows/` e garantir isolamento por teste arquitetural.
- **Etapa 2 — Separação Completa em 3 Camadas (`UseCase → AgentOrchestration → AgentHarness`)**:
  - [x] Extrair a orquestração de Memory 2.0, playbooks, `EvidenceLedger` e pós-processamento (`SessionSummary`, `ClosureIntentDetector`) para a camada `AgentOrchestration`.
  - [x] Tornar `AgentHarness` um executor puramente técnico (loop LLM ↔ MCP, limites, timeout, cancelamento e telemetria), sem dependências de domínio ou memória.
  - [x] Manter `ProcessAgentResponseUseCase` enxuto na fronteira de aplicação (tenant, workspace, sessão e `IChatProvider`).
- **Etapa 3 & 4 — Padronização de Contratos & Evolução das Estratégias**:
  - [x] Padronizar `AgentMessage`, `ToolDefinition`, `AgentExecutionRequest`, `AgentExecutionResult`, propagação de `correlationId`/`runId`/`callId` e separação de `EvidenceLedger` via `ToolEvidenceExtractor`.
  - [x] Consolidar `AgentDefinitionRegistry`, `EvidenceSufficiencyEvaluator` e perfis especializados (`incident-triage`, `session-summarizer`) sem alterar `AgentHarness.ts`.

---

# Fases Futuras

---

## Fase 7 — Control Plane & UI Administrativa
**Prioridade: 🟡 P2** | **Status: 🔄 Próximo Foco**

Desenvolvimento de um dashboard web unificado para operadores e administradores:

- Visão consolidada de execuções (`Agent Runs`), taxa de sucesso e custos em USD em tempo real.
- Gestão visual de tenants, usuários, servidores MCP e conexões com Slack/Google Chat.
- Curadoria e auditoria do histórico de memórias e governança de ferramentas.
- Inspeção detalhada de traces e pontuações de auto-avaliação.

---

## Futuro — Assisted & Autonomous Remediation
**Prioridade: 🔵 Long Term**

Evolução gradual dos níveis de autonomia do agente:

```text
Nível 0: Chat e esclarecimento de dúvidas
   ↓
Nível 1: Leitura de dados e telemetria (Read-only)
   ↓
Nível 2: Investigação autônoma e correlação de evidências
   ↓
Nível 3: Recomendação fundamentada de ação de suporte
   ↓
Nível 4: Remediação com aprovação humana (Human-in-the-loop)
   ↓
Nível 5: Remediação autônoma para padrões operacionais conhecidos e seguros
```
