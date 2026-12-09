# Arquitetura do Support Agent

O **Support Agent** adota os princípios de **Clean Architecture** e **Arquitetura Hexagonal (Ports & Adapters)** para desacoplar completamente a lógica de negócio do agente (raciocínio, ciclo iterativo, avaliação e memória) dos detalhes de infraestrutura (provedores de LLM, protocolos de comunicação, filas e bancos de dados).

---

## 1. Visão Geral e Diagrama do Sistema

O sistema é centrado no domínio e estruturado em **3 camadas desacopladas** (`Use Case` ➔ `AgentOrchestration` ➔ `AgentHarness` puro), com comunicação estrita através de contratos de interface (*Ports*) e contratos canônicos (`AgentContracts`) implementados por adaptadores (*Adapters*).

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                             Use Cases                                       │
│                     ProcessAgentResponseUseCase                             │
└──────────────────────────────────┬──────────────────────────────────────────┘
                                   │ (Propaga correlationId / delega resolução)
                                   ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                     Agent Orchestration Layer (src/orchestration)           │
│  AgentOrchestrator ──► AgentDefinitionRegistry (support-default, triage...) │
│        ├──► InvestigationEngine + PlaybookRegistry (Playbooks de Domínio)   │
│        ├──► MemoryContextCoordinator (STM + LTM + ContextAssembler/Tiktoken)│
│        └──► ToolEvidenceExtractor ──► EvidenceLedger & SufficiencyEvaluator │
└─────────┬────────────────────────┬───────────────────────┬──────────┬───────┘
          │ (AgentExecutionReq.)   │                       │          │
          ▼                        │                       │          │
┌──────────────────────────────────┴─────────┐             │          │
│     Agent Harness Layer — Runtime Puro     │             │          │
│ AgentHarness ─► ExecutionPolicy / Sanitizer│             │          │
└─────────┬────────────────────────┬─────────┘             │          │
          │                        │                       │          │
    ┌─────▼───────┐        ┌─────────▼─────────┐     ┌─────▼─────────┐ ┌─────▼─────────┐
    │ ILLMProvider│        │    IMCPClient     │     │IShortTermMem. │ │IMemoryRepos.  │
    └─────┬───────┘        └─────────┬─────────┘     └─────┬─────────┘ └─────┬─────────┘
          │                          │                     │                 │
    ┌─────▼───────┐        ┌─────────┴─────────┐     ┌─────▼─────────┐ ┌─────▼─────────┐
    │   OpenAI    │        │CompositeMCPClient │     │  Redis STM    │ │ MongoMemory   │
    │   Adapter   │        │(Governance/Router)│     │  (ioredis)    │ │ (Cosine/Vector│
    ├─────────────┤        └─────────┬─────────┘     └───────────────┘ └───────────────┘
    │  Anthropic  │                  │                                        ▲
    │   Adapter   │        ┌─────────┴─────────┐                              │
    ├─────────────┤        ▼                   ▼                              │
    │   DeepSeek  │   ┌─────────┐         ┌─────────┐                         │
    ├─────────────┤   │ K8s MCP │  ...    │Loki MCP │                         │
    │   Google    │   │(Adapter)│         │(Adapter)│                         │
    ├─────────────┤   └─────────┘         └─────────┘                         │
    │   Copilot   │                                                           │
    │   Adapter   │                                                           │
    └─────────────┘                                                           │
          │                                                                   │
          │ (Persiste Run) ┌────────────────────────────────────┐             │
          ▼                │      MemoryPromotionWorker         │     │
    ┌───────────────┐      │   - LLMMemoryExtractor             │     │
    │AgentRunRepos. │      │   - OpenAIEmbeddingProvider (1536d)├─────┘
    │(MongoDB: runs)│      │   - Deduplicação & Idempotência    │
    └───────┬───────┘      └────────────────────────────────────┘
            │
            │ (Enfileira auto-avaliação)
            ▼
    ┌────────────────────────────────────┐
    │       BullMQ Queue Service         │
    │     ('agent-evaluation' queue)     │
    └─────────────────┬──────────────────┘
                      │
                      ▼
    ┌────────────────────────────────────┐
    │        EvaluationWorker            │
    │   - SelfEvaluationPrompt (LLM)     │
    │   - ScoreCalculator (Composite)    │
    │   - Prometheus Metrics Gauges      │
    └─────────────────┬──────────────────┘
                      │
                      ▼
    ┌────────────────────────────────────┐
    │       EvaluationRepository         │
    │    (MongoDB: 'evaluations')        │
    └─────────────────┬──────────────────┘
                      │
                      ▼
    ┌────────────────────────────────────┐
    │        AggregationService          │
    │   - Versões, Comparação & Regressão│
    └─────────────────┬──────────────────┘
                      │
                      ▼
    ┌────────────────────────────────────┐
    │     EvaluationController (API)     │
    │       GET /api/evaluations/*       │
    └────────────────────────────────────┘
```

---

## 2. Camadas da Aplicação

### 2.1. Domain (`src/domain`)
O coração do software. Não possui dependências externas ou de frameworks.
- **Entidades Centrais**:
  - `AgentRun`: Representa a execução ponta a ponta do agente, registrando `runId`, `status`, `durationMs`, iterações, consumo de tokens, custos em USD e histórico de ferramentas invocadas.
  - `Memory`: Fatos e preferências extraídos, categorizados (`fact`, `preference`, `instruction`, `summary`), com peso de importância e vetor de embedding.
  - `Tenant`: Configuração de cliente/espaço, definindo chaves e modelos de LLM e configuração de MCP.
  - `ChatConfig`: Credenciais de provedores de chat (Slack e Google Chat) com segredos criptografados.
  - `User` & `Password`: Gestão de usuários com hashing forte (Argon2id/bcrypt) e associação multi-tenant.
  - `ToolCall` & `Message`: Estruturas puras de conversação e requisições de ferramentas.
- **Contratos Canônicos (`src/domain/contracts`)**:
  - `AgentContracts.ts`: Define os tipos canônicos independentes de protocolo LLM (`AgentMessage`, `ToolDefinition`, `AgentExecutionContext`) e adaptadores de fronteira (`toAgentMessage`, `fromAgentMessage`, `normalizeToolDefinition`), mantendo `correlationId`, `runId` e compatibilidade tipada entre Orquestração e Runtime.
- **Módulo de Workflows & Playbooks (`src/domain/workflows`)**:
  - `InvestigationEngine`: Engine de resolução SRE que avalia o contexto do usuário, seleciona playbooks aplicáveis no `PlaybookRegistry`, injeta o protocolo universal SRE e o Protocolo de Incerteza Calibrada (anti-alucinação), além de extrair e validar o `SessionSummary`.
  - `IInvestigationPlaybook`: Contrato base de um playbook de investigação (identificador, domínio, heurísticas `matches`, prompt especializado e ferramentas recomendadas).
  - `EvidenceLedger`: Agregação estruturada de evidências técnicas coletadas (logs, métricas, traces, eventos de pod e conexões de banco).
  - `EvidenceSufficiencyEvaluator`: Avalia a completude das evidências coletadas após a execução e classifica a suficiência diagnóstica (`high`, `medium`, `low`, `insufficient`) para orientar confiança e continuidade.
  - `InfrastructureToolDeduplicationStrategy`: Estratégia plugável de deduplicação semântica por recurso/alvo (`table_name`, `query`, `pod_name`, `service_name`, `endpoint`, etc.) injetada no runtime sem acoplar regras de infraestrutura ao `AgentHarness`.
  - `SessionSummary`: Value object / entidade que encapsula o Resumo Executivo da investigação, formatando o diagnóstico em Markdown corporativo para canais de chat.
  - `PlaybookRegistry`: Catálogo extensível com busca e seleção de múltiplos playbooks aplicáveis ao contexto, expondo `listIds()` e `getByDomain(domain)` para resolução orientada a estratégias.
  - **Playbooks de Domínio (`src/domain/workflows/playbooks/`)**:
    - `ApiErrorPlaybook`: Especialista em erros HTTP 5xx e falhas em APIs (Loki + Prometheus).
    - `LatencyTracePlaybook`: Especialista em tempo de resposta e degradação de performance (Tempo + p95/p99).
    - `KubernetesPlaybook`: Especialista em pods reiniciando, OOMKilled e eventos do cluster.
    - `DatabasePlaybook`: Especialista em esgotamento de pool de conexões, queries lentas e locks.

### 2.2. Ports (`src/domain/ports`)
Contratos de interface que definem tudo o que o domínio necessita do mundo exterior:
- **Orquestração & Execução Agentic**: `IAgentOrchestrator`, `IAgentHarness` (com `AgentDefinition`, `AgentExecutionRequest`, `AgentExecutionResult`, `AbortSignal`), `IToolDeduplicationStrategy`, `IContextAssembler`, `ITokenCounter`.
- **Inteligência e Ferramentas**: `ILLMProvider`, `IMCPClient`, `IEmbeddingProvider`, `IMemoryExtractor`.
- **Persistência e Filas**: `IMemoryRepository`, `IShortTermMemory`, `IAgentRunRepository`, `IEvaluationRepository`, `IQueueService`.
- **Canais e Segurança**: `IChatProvider`, `IChatConfigRepository`, `IEncryptionService`.

### 2.3. Agent Orchestration Layer (`src/orchestration`)
Camada responsável por resolver políticas de domínio, contexto de memória, escolha de estratégia de agente e pós-processamento de evidências antes e depois de invocar o runtime puro:
- **`AgentOrchestrator` (`IAgentOrchestrator`)**:
  1. Seleciona a definição de agente (`AgentDefinition`) via `AgentDefinitionRegistry` (usando `agentId` opcional ou fallback `'support-default'`).
  2. Aciona `InvestigationEngine` e `PlaybookRegistry` para enriquecer instruções quando a estratégia e os playbooks de domínio forem aplicáveis.
  3. Coordena montagem de contexto e orçamento de tokens através do `MemoryContextCoordinator`.
  4. Propaga `correlationId` e `AbortSignal` para o `AgentHarness` (reaproveitando o mesmo runtime puro para diferentes estratégias como `sre-investigation`, `incident-triage` e `session-summarizer`).
  5. Após a execução, extrai evidências estruturadas das chamadas reais de ferramenta via `ToolEvidenceExtractor` e computa o relatório `EvidenceSufficiencyEvaluator` (`evidenceSufficiency`).
- **`AgentDefinitionRegistry`**: Registro de perfis declarativos (`AgentDefinition`: `support-default`, `sre-investigation`, `incident-triage`, `session-summarizer`), parametrizando instruções de sistema, catálogo de ferramentas e metadados de estratégia sem alterar o `AgentHarness`.
- **`MemoryContextCoordinator`**: Encapsula leitura da memória de curto prazo (Redis STM), busca vetorial + reranking de memórias de longo prazo (MongoDB LTM) e empacotamento via `ContextAssembler` / `TiktokenAdapter` antes da chamada ao `AgentHarness`.
- **`ToolEvidenceExtractor`**: Popula o `EvidenceLedger` exclusivamente a partir dos registros bem-sucedidos de `ToolCallRecord` retornados pelo runtime, desacoplando extração de evidências das mensagens de protocolo LLM.

### 2.4. Agent Harness Layer — Runtime Puro (`src/harness`)
Runtime puramente agnóstico ao domínio encarregado apenas de executar o loop agentic sobre uma `AgentDefinition` e um contexto pré-montado (`preAssembledContext`):
- **`AgentHarness`**:
  1. Gera ou preserva identificadores únicos de execução (`runId`) e correlação distribuída (`correlationId`).
  2. Consome o `preAssembledContext` entregue pela camada de orquestração (sem acoplamento direto com STM, LTM, `ContextAssembler` ou `InvestigationEngine`).
  3. Executa o loop iterativo com o `ILLMProvider` observando cancelamento cooperativo via `AbortSignal`.
  4. Se o LLM requisitar chamada de ferramenta (`tool_call`), registra `callId` e `iteration`, despacha para o `IMCPClient`, aplica `ToolOutputSanitizer` e injeta a resposta no contexto.
  5. Em interrupções controladas (timeout drain, max_iterations, loop ou `AbortSignal`), preserva resposta/mensagens com `partial: true` e status apropriado (`completed`, `timeout`, `cancelled`, `max_iterations` ou `failed`).
  6. Finaliza a execução, persiste o `AgentRun` no MongoDB e emite eventos/telemetria enriquecidos com `runId` e `correlationId`.
- **`ExecutionPolicy`**: Guardrail operacional de execução que gerencia os limites do agente:
  - `maxIterations`: Limite máximo de iterações de ferramentas por execução (padrão elevado para **12**, configurável via `MAX_TOOL_ITERATIONS`).
  - `maxIdenticalToolCalls`: Limite de chamadas idênticas consecutivas da mesma ferramenta antes de abortar por estagnação/loop (padrão: **2**, configurável via `MAX_IDENTICAL_TOOL_CALLS`).
  - Timeouts defensivos: `mcpTimeoutMs` (25s), `llmTimeoutMs` (60s) e `maxRunTimeMs` (120s global).
  - `maxContextTokens`: Orçamento de tokens para a montagem de contexto (padrão: 4096).
  - `maxToolOutputChars`: Limite máximo de caracteres por payload de ferramenta antes do truncamento (padrão: 6000, configurável via `MAX_TOOL_OUTPUT_CHARS`).
  - `maxToolOutputLines`: Limite de linhas por payload de ferramenta antes do truncamento head+tail (padrão: 50, configurável via `MAX_TOOL_OUTPUT_LINES`).
- **`ToolOutputSanitizer` (Sanitização & Compressão de Saídas MCP)**:
  - Intercepta e compacta respostas de ferramentas MCP antes da injeção no histórico de conversação (`assembledContext`).
  - Remove metadados ruidosos de Kubernetes/observabilidade (`managedFields`, `ownerReferences`, `annotations`, `resourceVersion`, `uid`, etc.).
  - Aplica supressão recursiva de chaves vazias (`null`, listas e objetos vazios).
  - Trunca listas e logs mantendo preservação de início (head) e fim (tail, onde constam stack traces e causas reais).
  - Preserva integralmente o payload original em `AgentRun.toolCalls` para auditoria fiel.
- **Assinatura Canônica de Ferramentas & Estratégia de Deduplicação (`getToolCallSignature` + `IToolDeduplicationStrategy`)**:
  - Algoritmo de hashing determinístico (`sortKeysRecursively`) que normaliza a ordem das chaves dos parâmetros JSON (`name:sortedParamsJson`).
  - Delega a detecção de alvo semântico para `IToolDeduplicationStrategy` (`DefaultToolDeduplicationStrategy` genérico no Harness ou `InfrastructureToolDeduplicationStrategy` injetado via DI para infraestrutura/SRE).
  - Ao detectar repetições idênticas ou sobre o mesmo recurso, o Harness intercepta antes da chamada redundante ao MCP, injeta aviso orientativo e aciona síntese graciosa (`agent.llm_call:loop_detected_fallback`).
- **Dreno Gracioso por Proximidade de Timeout Global (`Graceful Timeout Drain`)**:
  - Parâmetro `timeoutDrainMarginMs` na `ExecutionPolicy` (padrão: 20s, configurável via `TIMEOUT_DRAIN_MARGIN_MS`).
  - Verifica o tempo restante antes de cada nova ferramenta: `remainingMs = maxRunTimeMs - (Date.now() - startTime)`.
  - Ao atingir a margem de segurança, bloqueia novas invocações de ferramentas externas e injeta aviso de sistema orientando o LLM a resumir as evidências coletadas em uma chamada com ferramentas vazias `[]` e timeout restrito à margem.
  - O `AgentRun` é finalizado com status `'completed'` (ou mantendo síntese parcial quando aplicável) em vez de ser abortado abruptamente como falha genérica (`'failed'`).

### 2.5. Use Cases (`src/usecases`)
Orquestram os fluxos de aplicação sem acoplar a regras específicas de canais ou detalhes do loop agentic:
- `ProcessAgentResponseUseCase`: Ponto de entrada chamado por webhooks ou workers para validar contexto, gerenciar sessão, propagar `correlationId` e delegar a resolução completa ao `IAgentOrchestrator` (o qual seleciona estratégia, monta memória e invoca o `AgentHarness`). Suporta resolução via `SpaceMapping` (Slack / Google Chat) ou resolução direta via prefixo `web:<workspaceId>` para o canal Web Chat, mantendo os guards cross-tenant.
- `RegisterTenantUseCase`, `RegisterUserUseCase`, `LoginUserUseCase`, `RegisterChatConfigUseCase`.

### 2.5. Infrastructure (`src/infrastructure`)
Adaptadores concretos das interfaces de domínio:
- **LLM**: `OpenAIAdapter`, `AnthropicAdapter`, `GeminiAdapter`, `CopilotAdapter`, unificados via `LLMFactory`.
- **MCP & Multi-MCP**: `MCPHttpAdapter` (JSON-RPC 2.0 direto) e `CompositeMCPClient` (agregação de múltiplos servidores MCP com namespacing determinístico `<serverId>__<toolName>`, roteamento inteligente com prefix stripping reverso, circuit breakers isolados e tolerância a falhas parciais).
- **Tool Governance**: `ToolGovernanceService` para classificação semântica preventiva de risco (`READ_ONLY`, `LOW_RISK`, `HIGH_RISK`, `FORBIDDEN`) e bloqueio preventivo de comandos destrutivos.
- **Embeddings**: `OpenAIEmbeddingProvider` (vetorização com `text-embedding-3-small`, 1536 dimensões).
- **Canais de Chat**: `GoogleChatAdapter`, `SlackChatAdapter` e `WebChatAdapter` (persistência defensiva no `ChatRepository` com deduplicação para viabilizar polling REST), instanciados dinamicamente via `ChatProviderFactory`.
- **Memória & Filas**: `RedisShortTermMemory` (ioredis), `BullMQAdapter` e workers (`BullMQWorker`, `MemoryPromotionWorker`, `EvaluationWorker`).
- **Segurança**: `AESEncryptionService` (AES-256-GCM para segredos em repouso e chaves MCP).

### 2.6. Repositories (`src/repositories`)
Implementações de acesso a dados em MongoDB nativo:
- `MongoMemoryRepository`: Armazena memórias e executa cálculo de similaridade de cosseno em memória ou queries semânticas.
- `AgentRunRepository`: Armazena execuções completas de agentes com paginação, filtros e agregadores analíticos.
- `EvaluationRepository`: Persiste resultados de auto-avaliação do agente.
- `ChatConfigRepository`, `TenantRepository`, `UserRepository`, `ChatRepository`.

---

## 3. Subsistema de Memória 2.0 (Recuperação Híbrida & Ciclo de Vida)

O Support Agent adota uma arquitetura de memória corporativa de alta fidelidade e governança contínua:

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                   DIÁLOGO ATIVO                                        │
└───────────────────────────┬────────────────────────────────┬───────────────────────────┘
                            │                                │
            (Contexto imediato da thread)        (Fatos duradouros / Resoluções / Incidentes)
                            │                                │
                            ▼                                ▼
               ┌────────────────────────┐       ┌────────────────────────┐
               │   Short-Term Memory    │       │    Long-Term Memory    │
               │         (Redis)        │       │   (MongoDB 2.0 Híbrido)│
               └────────────────────────┘       └────────────┬───────────┘
                                                             │
                         ┌───────────────────────────────────┴───────────────────────────────────┐
                         ▼                                                                       ▼
             ┌────────────────────────┐                                              ┌────────────────────────┐
             │  Recuperação Híbrida   │                                              │   Ciclo de Vida (TTL)  │
             │  • Vetorial (Cosseno)  │                                              │  • candidate (conf<0.8)│
             │  • Textual ($text)     │                                              │  • validated           │
             │  • RRF (k=60)          │                                              │  • active (conf>=0.8)  │
             │  • Contextual Reranker │                                              │  • updated             │
             └────────────────────────┘                                              │  • expired (TTL Mongo) │
                                                                                     └────────────────────────┘
```

### 3.1. Níveis de Memória
1. **Short-Term Memory (Redis)**:
   - Chave: `memory:short:{workspaceId}:{threadId}`.
   - Armazena as interações mais recentes da thread atual para manter a continuidade imediata.
   - TTL configurável por workspace/tenant.
2. **Long-Term Memory (MongoDB + Embeddings + Text Index)**:
   - Armazena o conhecimento permanente isolado rigorosamente por `tenantId` e `workspaceId`.
   - Índices nativos criados em `ensureIndexes()`:
     - Text Index composto: `{ content: 'text', tags: 'text' }` com pesos `{ tags: 5, content: 1 }`.
     - TTL Index nativo: `{ expiresAt: 1 }` com `expireAfterSeconds: 0`.
     - Índice composto multi-tenant: `{ tenantId: 1, workspaceId: 1, status: 1, createdAt: -1 }`.

### 3.2. Motor de Recuperação Híbrida & Algoritmo RRF (Reciprocal Rank Fusion)
A recuperação vetorial por similaridade de cosseno é excelente para proximidade semântica genérica, mas insuficiente em incidentes de infraestrutura que exigem correspondência exata de termos operacionais (códigos de erro como `ERR_DATABASE_POOL_EXHAUSTED`, códigos HTTP `504`, IDs de transação ou slugs de pods/serviços).

O método `searchHybrid` combina as duas técnicas via **Reciprocal Rank Fusion (RRF)**:
$$RRF(d) = \left( \frac{w_{\text{vec}}}{k + r_{\text{vec}}(d)} + \frac{w_{\text{text}}}{k + r_{\text{text}}(d)} \right) \cdot (1 + \text{importance} \cdot 0.2)$$

- **Constante $k=60$**: Suaviza a discrepância entre posições de ranking.
- **Pesos padrão**: $w_{\text{text}} = 1.2$ (prioriza termos técnicos exatos) e $w_{\text{vec}} = 1.0$.
- **Ponderação por Importância**: Memórias com peso operacional maior recebem um multiplicador de até 20%.

### 3.3. Contextual Memory Reranker (`ContextualMemoryReranker`)
Após a fusão RRF, o `ContextualMemoryReranker` refina os top-K candidatos aplicando:
1. **Extração de Termos Técnicos**: Regex para códigos HTTP (`100-599`), constantes de erro (`ERR_*`, `*_ERROR`), nomes de exceções (`*Exception`, `*Error`) e slugs de microsserviços.
2. **Bônus de Correspondência Exata**: Aumenta o score quando os termos operacionais da mensagem aparecem no conteúdo ou nas tags da memória.
3. **Decaimento Exponencial por Recência**:
   $$\text{Score}_{\text{final}} = \text{Score} \cdot e^{-\lambda \cdot \Delta t}$$
   Com fator $\lambda = 0.02$, correspondendo a uma meia-vida operacional de aproximadamente 35 dias para incidentes transitórios.

### 3.4. Máquina de Estados e Ciclo de Vida da Memória
O domínio (`MemoryLifecycle`) implementa uma máquina de estados estrita:

```text
    ┌──────────────┐
    │  candidate   │ ──(curadoria/validação)──► ┌─────────────┐
    └──────┬───────┘                            │  validated  │
           │                                    └──────┬──────┘
           │ (auto-ativação conf >= 0.8)               │
           └───────────────────┬───────────────────────┘
                               ▼
                        ┌─────────────┐
        ┌────────────── │   active    │ ◄─────────────┐
        │               └──────┬──────┘               │
        │ (edição)             │ (expiração TTL)      │ (re-ativação)
        ▼                      ▼                      │
  ┌───────────┐         ┌─────────────┐               │
  │  updated  │────────►│   expired   │───────────────┘
  └───────────┘         └─────────────┘
```

- **Classificação Inicial Automática**:
  - `LLMMemoryExtractor` atribui `confidenceScore` (0 a 1.0).
  - Se $\text{score} \ge 0.8$: status `active`.
  - Se $\text{score} < 0.8$: status `candidate` (aguarda curadoria humana).
- **TTL por Categoria**:
  - `incident`: TTL de 30 dias (fatos temporários de degradação).
  - `resolution`: TTL de 90 dias.
  - `fact` / `preference`: permanente (`expiresAt = null`).
- **Expiração & Purga**:
  - MongoDB TTL Index remove automaticamente documentos quando `expiresAt <= now`.
  - Repositório expõe `findExpired()` e `purgeExpired()` para limpeza programada e auditoria.

### 3.5. API REST de Governança (`/api/memories`)
Interface administrativa segura protegida por JWT, rate limiting e RBAC:
- `GET /api/memories`: Consulta paginada com filtros por tenant, workspace, status, tipo e tag (`viewer`, `operator`, `admin`).
- `POST /api/memories/search`: Execução operacional de busca híbrida com inspeção de scores vetoriais e textuais (`viewer`, `operator`, `admin`).
- `GET /api/memories/candidates`: Fila de memórias pendentes de curadoria humana (`operator`, `admin`).
- `PATCH /api/memories/:id/status`: Transição manual de status com validação de máquina de estados (`operator`, `admin`).
- `PUT /api/memories/:id`: Edição de conteúdo, importância e tags (`operator`, `admin`).
- `DELETE /api/memories/:id`: Exclusão definitiva de memória obsoleta (`admin`).

---

## 4. Subsistema Multi-MCP Platform & Governança de Ferramentas

O Support Agent evoluiu sua integração MCP de uma conexão ponto-a-ponto isolada para uma **Plataforma Multi-MCP Composta**, permitindo conectar simultaneamente múltiplos servidores especializados (Kubernetes, Observabilidade, Banco de Dados, etc.) sob o mesmo tenant de forma isolada, governada e com alto desempenho.

```text
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                     AgentOrchestrator (InvestigationEngine + Registry)                  │
│                       (Avalia Playbooks, Seleciona Domínios & Estratégia)              │
└───────────────────────────────────────────┬────────────────────────────────────────────┘
                                            │
                                            ▼
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                  CompositeMCPClient                                    │
│  ┌──────────────────────────────────────────────────────────────────────────────────┐  │
│  │ 1. Tool Discovery Contextual: filtra por domínios ('kubernetes', 'observability')│  │
│  │ 2. Namespacing Determinístico: expõe `<serverId>__<toolName>` ao LLM              │  │
│  │ 3. Tool Governance Service: avalia risco da tool antes da chamada               │  │
│  │    • READ_ONLY    ➔ Execução liberada                                            │  │
│  │    • FORBIDDEN    ➔ Bloqueio imediato preventivo sem crash                       │  │
│  │    • HIGH_RISK    ➔ Exige confirmação / aprovação manual                         │  │
│  │ 4. Roteamento Reverso & Prefix Stripping: envia `toolName` limpo ao servidor alvo │  │
│  └────────────────────────────────────────┬─────────────────────────────────────────┘  │
└───────────────────────────────────────────┼────────────────────────────────────────────┘
                                            │
                  ┌─────────────────────────┼─────────────────────────┐
                  ▼                         ▼                         ▼
        ┌───────────────────┐     ┌───────────────────┐     ┌───────────────────┐
        │  MCPHttpAdapter   │     │  MCPHttpAdapter   │     │  MCPHttpAdapter   │
        │  (k8s-cluster)    │     │  (observability)  │     │  (database-sql)   │
        ├───────────────────┤     ├───────────────────┤     ├───────────────────┤
        │ • Circuit Breaker │     │ • Circuit Breaker │     │ • Circuit Breaker │
        │   Isolado (k8s)   │     │   Isolado (obs)   │     │   Isolado (db)    │
        │ • Timeout próprio │     │ • Timeout próprio │     │ • Timeout próprio │
        │ • AES-256-GCM Key │     │ • AES-256-GCM Key │     │ • AES-256-GCM Key │
        └───────────────────┘     └───────────────────┘     └───────────────────┘
```

### 4.1. Namespacing e Roteamento Reverso
- **Evita Colisões**: Quando dois servidores exportam ferramentas com o mesmo nome (ex: `query` ou `get_status`), o `CompositeMCPClient` prefixa automaticamente as ferramentas como `<serverId>__<toolName>` (ex: `k8s__get_status` e `obs__get_status`).
- **Prefix Stripping**: Durante a execução, o cliente intercepta o ToolCall, identifica o servidor correspondente pelo prefixo, extrai o nome original da ferramenta e envia apenas o nome original para o servidor MCP remoto.

### 4.2. Isolamento de Falhas e Circuit Breakers Independentes
- **Tolerância a Falhas Parciais**: Conexões com múltiplos servidores são inicializadas em paralelo com `Promise.allSettled`. Se um dos servidores estiver indisponível ou instável, os demais continuam operando normalmente.
- **Circuit Breakers Isolados**: Cada servidor MCP possui seu próprio `CircuitBreaker` instanciado com o identificador `${tenantId}-${serverId}`. Se o servidor de observabilidade falhar repetidamente e abrir o circuito, o servidor de Kubernetes permanece 100% disponível.

### 4.3. Tool Governance & Matriz de Risco
O `ToolGovernanceService` intercepta chamadas de ferramentas prevenindo ações acidentais ou abusivas de agentes autônomos:
- **`READ_ONLY`**: Ferramentas de inspeção e telemetria (`get_*`, `list_*`, `query_*`, `describe_*`, `fetch_*`, `read_*`). Executadas com autonomia total.
- **`LOW_RISK`**: Ações operacionais informativas ou de baixo impacto (`ping_*`, `test_*`, `validate_*`, `check_*`).
- **`HIGH_RISK`**: Modificações de estado operacional (`restart_*`, `scale_*`, `deploy_*`, `rollback_*`). Exigem aprovação ou confirmação explícita (`requiresApproval: true`).
- **`FORBIDDEN`**: Ações destrutivas com risco de perda de dados irreversível (`delete_*`, `drop_*`, `truncate_*`, `kill_*`, `purge_*`). Bloqueadas preventivamente no cliente composto, retornando recusa estruturada para o agente sem abortar a conversa.
- **Políticas e Overrides por Tenant**: Suporte a expressões com wildcards glob (`*`) customizáveis por tenant via `ToolGovernancePolicy`.

### 4.4. Descoberta Contextual de Ferramentas (Contextual Discovery)
- Em vez de inundar a janela de contexto do LLM com dezenas de ferramentas de todos os servidores cadastrados, o `InvestigationEngine` analisa a mensagem do usuário e contexto da sessão para identificar os playbooks pertinentes (`kubernetes`, `api_error`, `latency_trace`, `database`).
- Os playbooks mapeiam seus domínios investigativos (`kubernetes`, `observability`, `database`), passando `ToolFilterOptions` ao `CompositeMCPClient.listTools({ domains })`.
- Somente ferramentas dos servidores pertencentes aos domínios ativos (além dos servidores default) são injetadas no prompt do LLM, economizando tokens e eliminando alucinações de escolha de ferramenta.

---

## 5. Pipeline de Telemetria e Avaliação Contínua

```text
[AgentHarness Finalizado]
         │
         ├─► Salva AgentRun no MongoDB (tokens, custo USD, tools, latência)
         │
         └─► Publica job na fila 'agent-evaluation' (BullMQ)
                  │
                  ▼
         [EvaluationWorker]
                  │
                  ├─► Prompt LLM 'Judge' (avalia resposta contra input e contexto)
                  ├─► ScoreCalculator:
                  │     • Answer Correctness (40%)
                  │     • Tool Selection Accuracy (25%)
                  │     • Context Relevance (15%)
                  │     • Hallucination Freedom (10%)
                  │     • Memory Usefulness (10%)
                  │
                  ├─► Atualiza Gauges no Prometheus (agent_evaluation_score)
                  └─► Salva Evaluation no MongoDB
```

- **Agregação e Detecção de Regressões**:
  - `AggregationService` calcula médias móveis por versão do agente (`promptVersion` ou release de código).
  - Comparações automatizadas detectam se uma nova versão introduziu queda de pontuação ou aumento anormal de alucinações.

---

## 6. Resiliência e Confiabilidade

1. **Circuit Breakers Isolados para MCP**:
   - Cada servidor MCP registrado mantém seu próprio estado de `CircuitBreaker`.
   - Falhas consecutivas em um servidor (ex: Loki) não afetam a disponibilidade dos outros (ex: Kubernetes).
2. **Idempotência**:
   - Webhooks de mensageria (Slack / Google Chat) e o canal Web Chat (`x-idempotency-key` / `idempotency-key` no `WebChatController`) utilizam chaves de idempotência baseadas em `eventId` ou hash SHA-256 no Redis (`IdempotencyGuard`) para prevenir respostas duplicadas.
3. **Limites de Execução e Trava Anti-Loop (Guardrails)**:
   - `ExecutionPolicy` limita a execução a 12 iterações por turno para permitir diagnósticos aprofundados sem interrupções precoces.
   - Detecção ativa de estagnação: intercepta loops repetitivos de ferramentas consecutivas idênticas (`maxIdenticalToolCalls: 2`) com fallback orientado a síntese.
   - Timeouts estritos por iteração de ferramenta (25s), por chamada de LLM (60s) e timeout global de segurança (120s).
4. **Graceful Shutdown**:
   - Tratamento de `SIGTERM` e `SIGINT` aguardando a finalização de jobs em execução no BullMQ e fechando pools de conexões de forma segura.

---

## 7. Observabilidade Nativa

O sistema possui observabilidade completa integrada aos três pilares:

| Pilar | Tecnologia | Detalhes |
|---|---|---|
| **Logs** | Pino + Grafana Loki | Formato JSON estruturado com correlação via `trace_id`, `span_id`, `tenantId`, `correlationId`, `runId` e `callId`. |
| **Métricas** | Prometheus | Expostas em `/metrics`. Coletam latência do loop agentic, contadores de tokens, chamadas MCP e gauges de avaliação. |
| **Tracing** | OpenTelemetry + Tempo | Spans granulares por requisição HTTP, iteração do Harness, chamadas de LLM, embeddings, operações de repositório e anotação contextual de loops (`agent.loop_detected`). |

Consulte [grafana-tempo-tracing.md](grafana-tempo-tracing.md) para detalhes da topologia de rastreamento.

---

## 8. Ciclo de Vida Híbrido de Sessão de Investigação (Session Lifecycle)

Para suportar investigações de incidentes de TI com início, meio e encerramento auditável, o agente implementa o modelo de **Ciclo de Vida Híbrido** gerenciado por `InvestigationSession`, `ClosureIntentDetector` e `SessionTimeoutSweeper`:

```text
                             [Nova Mensagem do Usuário]
                                         │
                                         ▼
                            ┌────────────────────────┐
                            │ ProcessAgentResponse   │
                            └───────────┬────────────┘
                                        │
                      Existe sessão ativa para a thread?
                                ├── Não ──► Cria InvestigationSession (ACTIVE)
                                └── Sim
                                     │
                      Está em AWAITING_CONFIRMATION?
                         ├── Sim: Checa ClosureIntentDetector
                         │     ├── 'CONFIRM_CLOSURE' ──► Fecha CLOSED_BY_USER + Emite Summary (0 tokens LLM)
                         │     └── 'REJECT_CLOSURE'  ──► Reverte para ACTIVE + Continua Investigação
                         └── Não: Checa Comando /encerrar
                               ├── Sim ──► Fecha CLOSED_BY_USER + Emite Summary
                               └── Não ──► session.touch() + Executa AgentOrchestrator ──► AgentHarness
                                                 │
                                 Orquestração emitiu SessionSummary?
                                       ├── Sim ──► session.proposeClosure() -> AWAITING_CONFIRMATION
                                       └── Não ──► Mantém ACTIVE
                                                 │
                                                 ▼
                                        [Salva no MongoDB]
```

### 8.1. Máquina de Estados

```mermaid
stateDiagram-v2
    [*] --> ACTIVE: Abertura da Thread / Mensagem
    ACTIVE --> ACTIVE: Novas Evidências / Perguntas
    ACTIVE --> AWAITING_CLOSURE_CONFIRMATION: Emissão do Resumo Executivo Preliminar
    AWAITING_CLOSURE_CONFIRMATION --> ACTIVE: Operador rejeita encerramento ("Não", novas perguntas)
    AWAITING_CLOSURE_CONFIRMATION --> CLOSED_BY_USER: Operador confirma ("Sim", "Encerrar")
    ACTIVE --> CLOSED_BY_TIMEOUT: Inatividade >= 1 hora (Sweeper)
    AWAITING_CLOSURE_CONFIRMATION --> CLOSED_BY_TIMEOUT: Inatividade >= 1 hora (Sweeper)
    CLOSED_BY_USER --> [*]: Emissão Formal do Resumo
    CLOSED_BY_TIMEOUT --> [*]: Síntese de Evidências do EvidenceLedger + Notificação
```

### 8.2. Modelo de Dados (`investigation_sessions`)

A coleção `investigation_sessions` no MongoDB armazena o histórico auditável de cada incidente:

```json
{
  "id": "sess-uuid-v4",
  "workspaceId": "ws-production",
  "threadId": "1710000000.123456",
  "channelId": "C0123456789",
  "status": "CLOSED_BY_USER",
  "startedAt": "2026-09-18T10:00:00.000Z",
  "lastInteractionAt": "2026-09-18T10:45:00.000Z",
  "closedAt": "2026-09-18T10:46:00.000Z",
  "idleTimeoutMs": 3600000,
  "evidenceLedger": {
    "logs": [...],
    "metrics": [...],
    "traces": [...],
    "infrastructure": [...],
    "database": [...]
  },
  "sessionSummary": {
    "runId": "run-uuid",
    "serviceName": "payment-api",
    "rootCauseHypothesis": "Pool de conexões exaurido",
    "recommendedActions": [...]
  },
  "metadata": { "source": "slack" },
  "updatedAt": "2026-09-18T10:46:00.000Z"
}
```

Índices configurados:
- `{ id: 1 }` (único)
- `{ workspaceId: 1, threadId: 1, status: 1 }` (recuperação da sessão ativa)
- `{ status: 1, lastInteractionAt: 1 }` (varredura rápida de inatividade para o `SessionTimeoutSweeper`)

---

## 9. Canal Web Chat & Polling REST (Fase 12)

Para permitir atendimento direto pela plataforma web mantendo o desacoplamento assíncrono, o canal `web` reutiliza a fila `BullMQ` (`BullMQAdapter` → `BullMQWorker`) e o `ChatRepository` (MongoDB):

```text
Web Platform (JWT)
   │
   ├─► POST /api/web-chat/messages (authMiddleware + tenantRateLimiter + tenantGuard + auditLogger)
   │        └─► WebChatController.sendMessage()
   │                 └─► BullMQAdapter.dispatchMessageProcessing("web:<workspaceId>", threadId, text, "web")
   │                          │
   │                          ▼
   │                     BullMQWorker ──► ChatProviderFactory.getProvider("web:<workspaceId>", "web")
   │                                           └─► WebChatAdapter(workspaceId, chatRepository)
   │                          │
   │                          ▼
   │                     ProcessAgentResponseUseCase ("web:<workspaceId>" -> workspaceId direto)
   │                          └─► ChatRepository.save(context)  [MongoDB: threads]
   │
   └─► GET /api/web-chat/:workspaceId/threads/:threadId/messages (authMiddleware + tenantGuard + auditLogger)
            └─► WebChatController.getMessages()
                     └─► ChatRepository.findById(threadId, workspaceId)
                              └─► Filtra estritamente role IN ('user', 'assistant') + ?after= / ?since=
```

- **Segurança & Isolamento Multi-Tenant**: Ambas as rotas exigem Bearer JWT (`authMiddleware`), validação de pertencimento ao workspace (`tenantGuard('workspaceId')` + `authorizeWorkspace` no controller) e filtragem estrita que omite mensagens `system` (saídas brutas de ferramentas MCP e avisos internos do harness).
- **Persistência Defensiva (`WebChatAdapter`)**: Evita duplicação quando `ProcessAgentResponseUseCase` já salvou a resposta do assistente, mas garante a persistência de fallbacks de erro, bloqueios de tenant inativo e notificações de inatividade emitidas pelo `SessionTimeoutSweeper` (que também reconhece threads com prefixo `web:`).

---

## 10. Autenticação GitHub Copilot Nativa (Device Flow + SSE) & Catálogo de Modelos (Fase 13)

Para eliminar proxies externos e habilitar o uso direto da assinatura **GitHub Copilot** por tenant/workspace, o backend implementa nativamente o fluxo completo de OAuth Device Flow, gestão segura de tokens e catálogo dinâmico de modelos:

```text
Frontend Modal (Admin JWT)
   │
   ├─► POST /api/auth/copilot/:workspaceId/device (requireRole(ADMIN))
   │        └─► GitHubDeviceAuthService ──► POST https://github.com/login/device/code
   │                 ├─► Redis: copilot:device:{sessionId} (status='pending', TTL=expiresIn)
   │                 └─► Background Polling ──► https://github.com/login/oauth/access_token
   │                          └─► Ao autorizar: CopilotAuthRepository.save() [MongoDB: copilot_auths, AES-256-GCM HKDF 'copilot']
   │                                           └─► EventEmitter.emit() ──► SSE 'status' ('authorized')
   │
   ├─► GET /api/auth/copilot/:workspaceId/device/:sessionId/events (SSE + revalidação pós-subscribe anti-TOCTOU)
   │        └─► Fallback REST: GET /api/auth/copilot/:workspaceId/device/:sessionId/status
   │
   └─► GET /api/llm/copilot/:workspaceId/models
            └─► CopilotModelCatalogService ──► CopilotTokenService (Redis: copilot:token:{workspaceId})
                                                    └─► GET https://api.githubcopilot.com/models (timeout 15s)

Execução do Agente & Workers (ProcessAgentResponseUseCase / EvaluationWorker / MemoryPromotionWorker)
   └─► LLMFactory.create(tenant.llmConfig, { workspaceId })
            └─► CopilotAdapter ──► CopilotTokenService.getCopilotToken(workspaceId)
                     └─► OpenAI SDK (baseURL = apiEndpoint validado) + Retry 1x em HTTP 401
```

### 10.1. Device Flow + SSE com Prevenção de TOCTOU e Fallback Polling
- **`GitHubDeviceAuthService`**: Inicia o Device Flow no GitHub (`AbortSignal.timeout(15_000)`), persiste o estado temporário da sessão no Redis (`copilot:device:{sessionId}`) e agenda o polling em background respeitando `interval`, `authorization_pending`, `slow_down` (+5s), `expired_token` e erros terminais. Ao receber `access_token`, consulta o login do usuário (`GET https://api.github.com/user`), persiste a credencial no MongoDB e atualiza a sessão no Redis com TTL terminal (`300s`), notificando assinantes via `EventEmitter`.
- **`CopilotAuthController` (`streamDeviceEvents`)**: Emite imediatamente o estado inicial (`event: status`), assina os eventos da sessão e **revalida `getSessionStatus` logo após a inscrição** para eliminar janelas de corrida (*TOCTOU*) caso a autorização seja concluída entre a leitura inicial e o registro do listener. Mantém heartbeat SSE (`: ping`) a cada `15_000 ms` e encerra o stream automaticamente ao atingir estado terminal (`authorized`, `expired`, `error`).
- **Fallback Polling**: Caso proxies corporativos bloqueiem conexões SSE de longa duração, o frontend pode consultar `GET /api/auth/copilot/:workspaceId/device/:sessionId/status` usando o mesmo contrato `PublicDeviceSessionState`.

### 10.2. Persistência Segura (`CopilotAuthRepository`)
- Armazena a entidade `CopilotAuth` na coleção `copilot_auths` com índice único `{ workspaceId: 1 }`.
- O campo `githubAccessToken` é cifrado em repouso via `AESEncryptionService` com contexto HKDF dedicado `'copilot'`, isolando o material criptográfico das chaves de chat e MCP.

### 10.3. Token Exchange, Cache Redis e Validação de `apiEndpoint` (`CopilotTokenService`)
- Busca o token em cache na chave `copilot:token:{workspaceId}`. Na ausência ou proximidade de expiração (`CACHE_EXPIRY_BUFFER_SECONDS = 60`), lê o `githubAccessToken` do `CopilotAuthRepository` e executa o token exchange em `https://api.github.com/copilot_internal/v2/token` (`AbortSignal.timeout(15_000)`).
- Armazena o bearer token no Redis com TTL reduzido por margem de segurança (`REDIS_TTL_BUFFER_SECONDS = 120`, mínimo de `30s`).
- **Prevenção de SSRF (`resolveApiEndpoint`)**: Valida rigorosamente o `endpoints.api` retornado pelo GitHub, aceitando apenas URLs `https://` sem credenciais embutidas ou porta customizada cujo hostname seja `api.githubcopilot.com` ou subdomínio `*.githubcopilot.com` (caso contrário, faz fallback para `https://api.githubcopilot.com`).

### 10.4. `CopilotAdapter`, `LLMFactory` e `CopilotModelCatalogService`
- **`CopilotAdapter`**: Implementa `ILLMProvider` (`providerName = 'github-copilot'`) utilizando o SDK `openai` com os headers esperados pela API do Copilot (`Copilot-Integration-Id`, `Editor-Version`, `Editor-Plugin-Version`, `Openai-Intent`). Se a chamada retornar HTTP `401`, invoca `tokenService.invalidateToken(workspaceId)`, solicita um novo bearer token e executa 1 retry transparente.
- **`LLMFactory` & Workers**: Exige `workspaceId` explícito ao instanciar `github-copilot` (sem fallback silencioso para `apiKey`), sendo propagado em `ProcessAgentResponseUseCase`, `EvaluationWorker` e `MemoryPromotionWorker`.
- **`CopilotModelCatalogService`**: Consulta `GET <apiEndpoint>/models` com `AbortSignal.timeout(15_000)` e normaliza os metadados (`id`, `name`, `vendor`, `modelPickerEnabled`, `capabilities`) para o endpoint `GET /api/llm/copilot/:workspaceId/models`.


