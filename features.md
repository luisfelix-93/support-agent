# Funcionalidades do Support Agent

Este documento apresenta o catálogo completo de recursos e capacidades técnicas do **Support Agent**, detalhando suas funcionalidades, comportamentos operacionais e valor de negócio.

---

## Sumário

1. [Runtime Agentic & Loop de Raciocínio (Agent Harness)](#1-runtime-agentic--loop-de-raciocínio-agent-harness)
2. [Suporte a Múltiplos Provedores de LLM](#2-suporte-a-múltiplos-provedores-de-llm)
3. [Integração Dinâmica com MCP (Model Context Protocol)](#3-integração-dinâmica-com-mcp-model-context-protocol)
4. [Memória Híbrida & Busca Semântica](#4-memória-híbrida--busca-semântica)
5. [Telemetria de Execuções e Custos (AgentRun)](#5-telemetria-de-execuções-e-custos-agentrun)
6. [Framework de Auto-Avaliação Contínua](#6-framework-de-auto-avaliação-contínua)
7. [Segurança, RBAC e Isolamento Multi-Tenant](#7-segurança-rbac-e-isolamento-multi-tenant)
8. [Integrações Omnichannel (Chat)](#8-integrações-omnichannel-chat)
9. [Observabilidade em Tempo Real](#9-observabilidade-em-tempo-real)
10. [Support Workflows & Investigação Especializada de Incidentes (Fase 4)](#10-support-workflows--investigação-especializada-de-incidentes-fase-4)
11. [Ciclo de Vida Híbrido de Sessão de Investigação (Session Lifecycle)](#11-ciclo-de-vida-híbrido-de-sessão-de-investigação-session-lifecycle)
12. [Resiliência Operacional contra Timeouts, Anti-Loop Semântico e Síntese Graciosa](#12-resiliência-operacional-contra-timeouts-anti-loop-semântico-e-síntese-graciosa)
13. [Web Chat na Plataforma & Polling REST (Fase 12)](#13-web-chat-na-plataforma--polling-rest-fase-12)
14. [Arquitetura Desacoplada em 3 Camadas, Contratos Canônicos & Estratégias de Agentes (Fase 6.5)](#14-arquitetura-desacoplada-em-3-camadas-contratos-canônicos--estratégias-de-agentes-fase-65)

---

## 1. Runtime Agentic & Loop de Raciocínio (Agent Harness)

O agente opera através da separação explícita entre a camada de orquestração (`IAgentOrchestrator` / `AgentOrchestrator`) e um runtime autônomo puro (`IAgentHarness` / `AgentHarness`), capaz de resolver solicitações complexas por meio de raciocínio iterativo sem acoplar regras de negócio ou memória ao loop de execução:

- **Loop Iterativo Autônomo Puro**: Recebe `AgentDefinition` e `preAssembledContext`, gerencia iterações LLM/MCP, suporta cancelamento cooperativo via `AbortSignal` e preserva resultados parciais (`partial: true`) quando interrompido por timeout, limite de iterações ou cancelamento.
- **Rastreamento por `correlationId`, `runId` e `callId`**: Cada interação propaga um `correlationId` ponta a ponta da entrada ao runtime, associa um `runId` único por execução e identifica cada chamada de ferramenta com `callId` e `iteration`.
- **Guardrails de Execução (`ExecutionPolicy`)**:
  - Limite operacional padrão de **12 iterações de ferramentas** por execução (`MAX_TOOL_ITERATIONS`), viabilizando investigações aprofundadas em um único turno sem interrupções precoces.
  - Timeout por iteração (`MCP_TIMEOUT_MS`), timeout de resposta do LLM (`LLM_TIMEOUT_MS`) e timeout global de processamento (`MAX_RUN_TIME_MS`).
  - Interceptação forçada exigindo resposta final de síntese caso o teto seja atingido.
- **Detecção de Estagnação & Trava Anti-Loop**:
  - **Normalização Canônica (`getToolCallSignature`)**: Algoritmo recursivo que ordena chaves de argumentos JSON, eliminando falsos negativos por inversão cosmética de campos.
  - **Corte de Chamadas Repetitivas**: Detecta quando o modelo requisita consecutivamente a mesma ferramenta com argumentos idênticos ($\ge 2$ vezes, configurável via `MAX_IDENTICAL_TOOL_CALLS`).
  - **Interrupção Preventiva**: O Harness intercepta a requisição antes da chamada redundante ao servidor MCP, economizando latência e chamadas de rede externas.
  - **Síntese Graciosa de Fallback**: Injeta aviso orientativo no contexto e invoca o LLM sem ferramentas (`tools: []`) para resumir os dados coletados até o momento.
- **Sanitização & Compactação de Saídas MCP (`ToolOutputSanitizer`)**:
  - **Poda Seletiva de Metadados**: Remove ruído e campos redundantes em JSONs de Kubernetes/observabilidade (`managedFields`, `ownerReferences`, `annotations`, `uid`, `resourceVersion`).
  - **Supressão Recursiva**: Elimina valores nulos, coleções vazias e objetos sem campos para maximizar a densidade informacional.
  - **Truncamento de Linhas com Preservação de Head & Tail**: Limita logs e tabelas (`MAX_TOOL_OUTPUT_LINES=50`) preservando o início da inicialização e o final onde constam exceções e stack traces.
  - **Teto Seguro de Caracteres**: Impede estouro de contexto (`MAX_TOOL_OUTPUT_CHARS=6000`) truncando saídas anômalas antes de alimentar o LLM no turno seguinte.
  - **Auditoria Preservada**: O payload bruto original permanece registrado em `AgentRun.toolCalls` para auditoria e métricas fiéis.
- **Tratamento Resiliente de Ferramentas**: Falhas ou timeouts em ferramentas não quebram o atendimento; o erro é formatado e entregue como contexto para que o LLM tente uma abordagem alternativa ou explique a situação ao usuário.

---

## 2. Suporte a Múltiplos Provedores de LLM

O sistema implementa uma camada de abstração unificada (`ILLMProvider`) que permite ao operador alternar provedores e modelos dinamicamente por tenant:

| Provedor | Modelos Suportados (Exemplos) | Protocolo / SDK |
|---|---|---|
| **OpenAI** | `gpt-4o`, `gpt-4o-mini`, `gpt-4-turbo` | OpenAI SDK oficial (Chat Completions) |
| **Anthropic** | `claude-3-5-sonnet`, `claude-3-opus`, `claude-3-haiku` | Anthropic SDK oficial (Messages API com tool use) |
| **DeepSeek** | `deepseek-chat` (V3), `deepseek-reasoner` (R1) | OpenAI Compatible API via `baseURL` |
| **Google Gemini** | `gemini-1.5-pro`, `gemini-1.5-flash` | Google Generative AI SDK |
| **GitHub Copilot** | Catálogo dinâmico filtrado da assinatura Copilot do workspace (ex.: `claude-haiku-5.5`, `claude-sonnet-5.5`, `gpt-6.1-sol`, `gpt-5.3-codex`, `kimi-k3`, `gpt-4o`) | OAuth Device Flow + SSE + Token Exchange + Roteamento Multi-Protocolo (`/chat/completions` & `/responses` em `api.githubcopilot.com`) |

- **Troca Transparente**: A configuração do provedor, modelo e chave de API é definida dinamicamente por `workspaceId` no MongoDB, refletindo imediatamente no atendimento e nos workers (`ProcessAgentResponseUse`, `MemoryPromotionWorker` e `EvaluationWorker`) sem reiniciar a aplicação.
- **Tradução Automática de Ferramentas**: O sistema converte esquemas de ferramentas MCP para o formato nativo de function calling de cada provedor e protocolo (OpenAI Chat Completions `tools`, OpenAI Responses API `tools` flat com `strict: false`, Anthropic `tools` e Gemini).

### 2.1. Integração Nativa GitHub Copilot & Roteamento Multi-Protocolo
- **Autenticação OAuth Device Flow + SSE (`GitHubDeviceAuthService` & `CopilotTokenService`)**:
  - Fluxo nativo sem proxy externo (`POST /api/auth/copilot/:workspaceId/device`) com sessão temporária no Redis (`copilot:device:{sessionId}`), acompanhamento em tempo real via Server-Sent Events (`GET .../events`) e fallback REST (`GET .../status`).
  - Persistência criptografada do `githubAccessToken` por workspace (`copilot_auths`) e troca automática pelo token de sessão de curta duração do Copilot com cache no Redis (`copilot:token:{workspaceId}`) e renovação transparente em `401`.
- **Catálogo Elegível Estrito (`CopilotModelCatalogService`)**:
  - Consulta `GET /api/llm/copilot/:workspaceId/models` com cache curto no Redis (`copilot:models:{workspaceId}`, TTL `60s` e timeout de proteção de `500ms`) e validação anti-SSRF do `apiEndpoint` (`https://*.githubcopilot.com`, `redirect: 'error'`).
  - Filtra estritamente modelos prontos para uso no agente: exige `modelPickerEnabled === true`, `capabilities.type === 'chat'`, `capabilities.supports.tool_calls === true`, `policy.state` permitido (`'enabled'` ou ausente) e endpoint suportado (`/chat/completions` ou `/responses`), bloqueando modelos internos/experimentais (`modelPickerEnabled: false`).
- **Roteamento Automático `/chat/completions` vs. `/responses` (`CopilotAdapter`)**:
  - Seleciona automaticamente a estratégia de execução com base nos `supportedEndpoints` do modelo no catálogo (`ICopilotModelCatalog.getModelById`):
    - **`CopilotChatCompletionsStrategy` (`/chat/completions`)**: atende modelos compatíveis com Chat Completions tradicional (ex.: `claude-haiku-5.5`, `kimi-k3`, `gpt-4o`).
    - **`CopilotResponsesStrategy` (`/responses`)**: atende modelos da geração GPT-5.x/GPT-6.x e Codex (ex.: `gpt-6.1-sol`, `gpt-5.6-sol`, `gpt-5.3-codex`) via OpenAI Responses API, consolidando mensagens `system` em `instructions`, mapeando `user`/`assistant` em `input` e extraindo `function_call`, `output_text` e `usage`.
  - **Fallback Defensivo & Sanitização**: executa no máximo 1 fallback reativo de `/chat/completions` para `/responses` caso a API retorne HTTP `400` (`unsupported_api_for_model` ou `model_not_supported`) na ausência de metadado prévio de endpoint, e sanitiza recursivamente argumentos JSON de `tool_call` contra *prototype pollution* (`__proto__`, `constructor`, `prototype`).
- **Headers Centralizados (`CopilotHeaders`)**:
  - Unifica `Editor-Version`, `Editor-Plugin-Version`, `User-Agent`, `Copilot-Integration-Id` e `X-Initiator` (`'user'` vs `'agent'` conforme o papel da última mensagem do contexto).
  - Suporta overrides operacionais via `GITHUB_COPILOT_EDITOR_VERSION` e `GITHUB_COPILOT_PLUGIN_VERSION` com sanitização contra caracteres de controle ASCII (prevenção de *header injection*).

### 2.2. API Unificada de Configuração LLM por Workspace & Fallback Automático
- **Consulta e Atualização (`GET` / `PATCH /api/llm/:workspaceId/config`)**:
  - Consulta segura para membros do workspace sem jamais expor chaves reais (`hasApiKey`, `maskedApiKey`, resumo de `fallbackLlmConfig` e `copilotConnected`), e mutação restrita a `Role.ADMIN` com rejeição de placeholders mascarados (`****` / `***...`).
- **Preservação e Restauração de Fallback BYOK**:
  - Ao migrar de um provedor BYOK para `github-copilot`, o provedor anterior e sua chave criptografada são preservados em `fallbackLlmConfig` (mantidos intactos em trocas subsequentes entre modelos Copilot).
  - Na desconexão (`DELETE /api/auth/copilot/:workspaceId`), restaura automaticamente `fallbackLlmConfig` como configuração ativa e invalida os caches do Copilot; caso o workspace esteja ativo em `github-copilot` sem fallback configurado, bloqueia a operação com `409 Conflict` para evitar indisponibilidade do agente.

---

## 3. Integração Dinâmica com MCP (Model Context Protocol)

O Support Agent integra-se a servidores de ferramentas através do protocolo aberto **MCP (Model Context Protocol)** da Anthropic:

- **Handshake JSON-RPC 2.0**: Negociação em 3 etapas (`initialize` → troca de capabilities → `notifications/initialized`).
- **Descoberta Automática (`tools/list`)**: As ferramentas disponíveis no servidor MCP (como busca de logs, consulta a bancos de dados ou APIs internas) são descobertas dinamicamente na inicialização ou a cada ciclo.
- **Execução Segura (`tools/call`)**: Invocação remota com validação de esquema de entrada (JSON Schema).
- **Circuit Breaker Integrado**: Se o servidor MCP apresentar falhas consecutivas ou indisponibilidade, o circuito se abre temporariamente para evitar degradação de desempenho.

---

## 4. Memória Híbrida & Busca Semântica

O agente combina memória volátil de sessão com memória persistente vetorial para fornecer respostas altamente contextuais:

### 4.1. Short-Term Memory (Redis)
- Armazena o histórico recente da conversa por thread: `memory:short:{workspaceId}:{threadId}`.
- Permite continuidade fluida de diálogo em canais de chat.
- Expiração com TTL configurável para economia de recursos.

### 4.2. Long-Term Memory (MongoDB + Embeddings)
- Armazena memórias estruturadas categorizadas por tipo:
  - `fact`: Fatos sobre o ambiente do usuário (ex: "O servidor de homologação roda em Ubuntu 22.04").
  - `preference`: Preferências de atendimento (ex: "O usuário prefere respostas diretas com código").
  - `instruction`: Regras de negócio ou acordos de suporte específicos do tenant.
  - `summary`: Resumos consolidados de incidentes passados.
- **Busca Semântica por Cosseno**: Vetorização via OpenAI (`text-embedding-3-small`, 1536 dimensões). Ao receber uma consulta, o repositório recupera os fatos mais relevantes por similaridade matemática e os injeta no prompt.

### 4.3. Promoção Assíncrona via Fila (`MemoryPromotionWorker`)
- Após responder ao usuário, o diálogo é enfileirado no BullMQ (`memory-promotion`).
- Em segundo plano, o LLM extrai fatos relevantes, deduplica contra a base existente, gera os embeddings e persiste no MongoDB com **zero acréscimo de latência** para o usuário final.

### 4.4. Orçamento de Tokens (`ContextAssembler` & `TiktokenAdapter`)
- Calcula a contagem exata de tokens via algoritmo BPE (Byte Pair Encoding) compatível com ChatML (`cl100k_base`).
- Realiza truncamento inteligente, preservando instruções de sistema e memórias relevantes enquanto descarta mensagens históricas excedentes.

---

## 5. Telemetria de Execuções e Custos (`AgentRun`)

Cada interação processada é registrada como uma entidade imutável de telemetria:

- **Dados Registrados por Run**:
  - `runId`, `tenantId`, `workspaceId`, `threadId`.
  - Timestamp de início, término e `durationMs`.
  - Número total de iterações e status final (`completed`, `failed`, `timeout`, `cancelled`, `max_iterations`).
  - Histórico detalhado de ferramentas invocadas (`callId`, `iteration`, nome, argumentos, duração e status).
  - Chamadas de LLM (tokens de entrada, tokens de saída, tokens totais, latência).
- **Cálculo Automático de Custos em USD**:
  - Tabela de preços atualizada por milhão de tokens para cada modelo (OpenAI, Anthropic, Gemini, DeepSeek).
  - Custo total calculado e persistido por run.
- **API REST de Analytics (`/api/agent-runs`)**:
  - Listagem paginada com filtros por tenant, data, status e modelo.
  - Agregação de consumo financeiro total e detalhamento de gastos por tenant.
  - Relatório de ferramentas mais utilizadas, taxas de erro e latência média por ferramenta MCP.
  - Distribuição de consumo de tokens e custos por provedor/modelo.

---

## 6. Framework de Auto-Avaliação Contínua

O sistema avalia a qualidade de suas próprias respostas sem necessidade de intervenção humana imediata:

- **Pipeline Assíncrono via BullMQ**: Cada execução finalizada gera um job na fila `agent-evaluation`.
- **LLM Judge**: Um modelo avaliador analisa a pergunta do usuário, o contexto fornecido e a resposta final emitida.
- **Pontuação Composta Ponderada (0 a 1.0)**:
  - **Answer Correctness (40%)**: A resposta respondeu diretamente ao problema com precisão?
  - **Tool Selection Accuracy (25%)**: As ferramentas corretas foram chamadas com argumentos adequados?
  - **Context Relevance (15%)**: As informações recuperadas do histórico e memórias foram bem aproveitadas?
  - **Hallucination Freedom (10%)**: A resposta contém dados inventados ou não fundamentados?
  - **Memory Usefulness (10%)**: As memórias de longo prazo injetadas foram úteis?
- **Detecção de Regressão e Baseline**:
  - Agregação estatística de scores por versão de prompt ou release de software.
  - Comparações automatizadas para identificar degradação de desempenho entre versões.

---

## 7. Segurança, RBAC e Isolamento Multi-Tenant

- **Isolamento de Dados Estrito**:
  - Todas as coleções do MongoDB (`tenants`, `memories`, `agent_runs`, `evaluations`, `chat_configs`, `copilot_auths`) possuem particionamento obrigatório por `tenantId` / `workspaceId`.
  - Chaves do Redis isoladas com prefixos por workspace.
- **Autenticação Dupla**:
  - Usuários e operadores autenticam-se via Bearer Token **JWT**.
  - Sistemas externos e webhooks utilizam **API Keys** por tenant.
- **Controle de Acesso Baseado em Papéis (RBAC)**:
  - `admin`: Gerenciamento completo de tenants, usuários, credenciais e configurações de segurança.
  - `operator`: Acesso a dashboards analíticos, consulta a runs de agentes e triggering de avaliações.
  - `viewer`: Consulta apenas-leitura a relatórios e métricas de desempenho.
- **Criptografia em Repouso com Isolamento HKDF**:
  - Credenciais sensíveis (tokens de bot/signing secrets de chat, chaves `apiKey` de provedores LLM ativos e de `fallbackLlmConfig`, chaves de servidores MCP e `githubAccessToken` do GitHub Copilot) são criptografadas no MongoDB com **AES-256-GCM** utilizando derivação de chave isolada por contexto HKDF (`'copilot'`, `'llm'`, `'mcp'`, etc.).
- **Segurança de Credenciais**:
  - Senhas de usuários utilizam algoritmos modernos de derivação de chave com salt (Argon2id/bcrypt).

---

## 8. Integrações Omnichannel (Chat)

- **Slack Integration**:
  - Suporte ao Slack Event API (menções de bot `@SupportAgent` e mensagens diretas).
  - Validação criptográfica de assinatura (`X-Slack-Signature`) por workspace utilizando o `signingSecret` correspondente.
  - Multi-tenant dinâmico: mapeia requisições do Slack pelo `team_id`.
- **Google Chat Integration**:
  - Suporte a eventos de mensagens do Google Chat Spaces.
  - Mapeamento dinâmico de `spaceId` para `workspaceId` cadastrado.
- **Web Chat Integration (Plataforma Web)**:
  - Recebimento assíncrono via `POST /api/web-chat/messages` (`202 Accepted`) autenticado por JWT e isolado por `tenantGuard('workspaceId')`, com suporte a `threadId` automático (`web:<uuid>`) e idempotência opcional (`x-idempotency-key`).
  - Entrega de respostas via Polling REST (`GET /api/web-chat/:workspaceId/threads/:threadId/messages`) com filtros incrementais (`?after=`, `?since=`) e omissão estrita de mensagens internas `system`.
- **Fila e Idempotência**:
  - Mensagens recebidas dos chats são despachadas para o BullMQ com chaves de deduplicação no Redis (`IdempotencyGuard`) para prevenir respostas duplicadas geradas por retries automáticos das plataformas ou reenvios do cliente.

---

## 9. Observabilidade em Tempo Real

- **Métricas Prometheus (`/metrics`)**:
  - Contadores de mensagens processadas por tenant e canal.
  - Histogramas de latência de resposta do agente e de execução de ferramentas MCP.
  - Gauges de pontuação média de avaliação (`agent_evaluation_score`).
  - Contadores de erros por tipo de exceção.
- **Logs Estruturados Pino**:
  - Saída nativa em formato JSON com carimbo de tempo ISO.
  - Injeção automática de `trace_id`, `span_id`, `correlationId`, `runId`, `callId` e `tenantId` para correlação no **Grafana Loki**.
  - Diagnóstico enriquecido de falhas de inferência LLM (`provider`, `model`, `endpoint` `/chat/completions` vs `/responses`, `status` HTTP e `code` upstream) no `AgentHarness` e `CopilotAdapter`, sem exposição de tokens ou headers de autenticação.
- **Tracing Distribuído OpenTelemetry**:
  - Exportação OTLP para o **Grafana Tempo**.
  - Rastreamento ponta a ponta desde o recebimento do webhook até o despacho da mensagem de resposta.
- **Health Checks (`/health`)**:
  - Liveness probe: status do processo Node.js.
  - Readiness probe: verificação ativa de conectividade com MongoDB, Redis e workers.

---

## 10. Support Workflows & Investigação Especializada de Incidentes (Fase 4)

O Support Agent evoluiu de um bot conversacional reativo para uma **plataforma autônoma de investigação de incidentes de TI**, integrando um **Core SRE Investigation Engine** e um catálogo de **Playbooks Modulares Conectáveis (Pluggable Playbooks)**:

- **Investigation Engine (Core SRE)**:
  - Triagem inteligente de sintomas na mensagem do usuário.
  - Orquestração do ciclo universal de troubleshooting: *Triagem ➔ Hipótese ➔ Coleta de Evidências ➔ Correlação Cruzada ➔ Causa Raiz (RCA) ➔ Session Summary*.
  - Ativação transparente: conversas e dúvidas rotineiras de suporte continuam sendo respondidas de forma limpa e direta sem sobrecarga de protocolos de incidente.
- **Catálogo de Playbooks Especializados**:
  - **API & Service Errors (`ApiErrorPlaybook`)**: Especialista em erros HTTP 5xx, falhas e exceções em endpoints. Consulta logs no Grafana Loki (`loki_query_logs`) e correlaciona com taxas de requisição de falha no Prometheus (`prometheus_query`).
  - **Latency & Distributed Tracing (`LatencyTracePlaybook`)**: Diagnóstico de degradação de tempo de resposta e percentis anômalos (p95/p99). Inspeciona traces distribuídos no Grafana Tempo (`tempo_query_trace`) para isolar o span gargalo (banco, chamada RPC ou serviço externo).
  - **Kubernetes & Infrastructure (`KubernetesPlaybook`)**: Diagnóstico de pods em `CrashLoopBackOff`, eventos de `OOMKilled` (Exit Code 137), contagem de restarts e limites de CPU/Memória vs consumo real.
  - **Database & Connection Pool (`DatabasePlaybook`)**: Diagnóstico de exaustão de pool de conexões (HikariCP, etc.), detecção de queries em execução anômala (*slow queries*) e contenção por *table locks* ou *deadlocks*.
- **Investigação Cruzada (Cross-Domain)**:
  - Múltiplos playbooks podem ser ativados cooperativamente na mesma sessão (ex: erro 500 na API decorrente de esgotamento de conexões no PostgreSQL).
- **Caderno de Evidências (`EvidenceLedger`)**:
  - Estrutura de domínio para consolidação e formatação de evidências de telemetria coletadas pelo agente ao longo do ciclo iterativo.
- **Resumo Executivo de Sessão (`SessionSummary`)**:
  - Formatação corporativa padronizada ao final de cada diagnóstico, contendo: `runId`, serviço afetado, janela temporal do incidente, evidências consolidadas (logs, métricas, traces, infra, db), hipótese fundamentada de causa raiz (RCA) e ações recomendadas de mitigação e correção estrutural.
  - Expõe propriedade `isConditional` para diferenciar conclusões factuais de hipóteses com disclaimer.
- **Protocolo de Incerteza Calibrada & Anti-Alucinação**:
  - Quando ferramentas de monitoramento e logs retornam telemetria normal ou inconclusiva, o agente é proibido de inventar causas de raiz categóricas.
  - Adota formalmente a tag `[HIPÓTESE CONDICIONAL - EVIDÊNCIA INCONCLUSIVA]`, estruturando a resposta com: verificações normais realizadas, disclaimer de evidência direta ausente, hipóteses prováveis baseadas em incidentes similares e próximas ferramentas ou testes sugeridos.
- **Autonomia Controlada (Read-Only)**:
  - O agente coleta evidências, correlaciona dados e recomenda ações de remediação, sem executar comandos destrutivos ou mutações de infraestrutura sem supervisão humana.

---

## 11. Ciclo de Vida Híbrido de Sessão de Investigação (Session Lifecycle)

O Support Agent implementa um **ciclo de vida formal de sessões de investigação** (`InvestigationSession`), eliminando sessões órfãs e entregando relatórios de síntese executiva no momento exato da resolução:

- **Máquina de Estados de Domínio**:
  - `ACTIVE`: Sessão em andamento investigando o incidente de forma iterativa.
  - `AWAITING_CLOSURE_CONFIRMATION`: Causa raiz identificada e resumo preliminar emitido, aguardando validação do operador.
  - `CLOSED_BY_USER`: Encerramento ativo confirmado diretamente pelo operador via chat.
  - `CLOSED_BY_TIMEOUT`: Encerramento automático acionado por tempo limite de inatividade.
- **Encerramento Conversacional Ativo (User-Driven)**:
  - Ao emitir a hipótese de causa raiz e ações recomendadas, o agente anexa automaticamente um convite interativo de encerramento.
  - **Detector Semântico de Intenção (`ClosureIntentDetector`)**:
    - Reconhece afirmações diretas (*"Sim"*, *"Ok"*, *"Pode encerrar"*, *"Concluído"*), transitando para `CLOSED_BY_USER` e emitindo o `SessionSummary` formatado sem chamadas adicionais de LLM.
    - Reconhece intenções de continuidade (*"Não"*, *"Ainda não"*, *"Verifique também o banco"*), revertendo para `ACTIVE` e continuando a investigação normalmente.
    - Suporta comandos explícitos a qualquer momento (`/encerrar`, `/close`, `/finalizar`).
- **Salvaguarda Automática por Inatividade (Idle Timeout & Sweeper)**:
  - **Janela de Inatividade**: TTL configurável por sessão (padrão de 1 hora = `3.600.000 ms`), reiniciado a cada nova mensagem trocada (`touch()`).
  - **Sweeper em Segundo Plano (`SessionTimeoutSweeper`)**: Varre periodicamente sessões inativas com `lastInteractionAt <= cutoffDate`.
  - **Compilação Automática de Resumo**: Caso o operador abandone o chat após resolver a emergência, o sweeper sintetiza as evidências do `EvidenceLedger` em um `SessionSummary` estruturado e despacha a notificação na thread via `ChatProviderFactory`.
  - **Worker Resiliente (`SessionTimeoutWorker`)**: Executa periodicamente em loop não-bloqueante com proteção contra concorrência (`isBusy`) e disparo manual sob demanda (`triggerNow()`).
- **Observabilidade & Métricas de Sessão (Prometheus)**:
  - `agent_sessions_total`: Contador de sessões de investigação abertas por workspace.
  - `agent_sessions_closed_total{workspaceId, reason="user|timeout"}`: Contabilização de encerramentos ativos vs expirações por inatividade.
  - `agent_session_duration_seconds{workspaceId, reason}`: Histograma com a duração total das investigações de suporte (buckets até 4 horas).

---

## 12. Resiliência Operacional contra Timeouts, Anti-Loop Semântico e Síntese Graciosa

Para eliminar incidentes de estouro de tempo limite global e evitar ciclos improdutivos de exploração de ferramentas, o Support Agent conta com salvaguardas avançadas no runtime `AgentHarness`:

- **Detector Anti-Loop Semântico & por Alvo (`IToolDeduplicationStrategy` / `InfrastructureToolDeduplicationStrategy`)**:
  - Estratégia plugável injetada no runtime que extrai o recurso/alvo principal de ferramentas de diagnóstico (`table_name`, `table`, `query`, `collection_name`, `pod_name`, `service_name`, `endpoint`, etc.).
  - Normaliza espaçamentos e desconsidera variações cosméticas secundárias (`output_format`, `format`, `pretty`, `verbose`, etc.).
  - Trava chamadas consecutivas redundantes para o mesmo recurso na 2ª tentativa, prevenindo que o LLM alterne entre JSON e Markdown sem agregar evidências novas.
- **Síntese Graciosa por Proximidade de Timeout Global (`Graceful Timeout Drain`)**:
  - Monitora o tempo restante antes de cada nova ferramenta: `remainingMs = maxRunTimeMs - (Date.now() - startTime)`.
  - Quando `remainingMs <= timeoutDrainMarginMs` (padrão: 20s, configurável via `TIMEOUT_DRAIN_MARGIN_MS`), bloqueia novas ferramentas externas e orienta o modelo a produzir a síntese conclusiva das evidências já obtidas.
  - O atendimento é finalizado com status `'completed'`, entregando o diagnóstico e resumo das evidências ao operador em vez de abortar com falha genérica (`'failed'`).
- **Diretriz Operacional Anti-Redundância de Schemas**:
  - Orienta o agente a nunca chamar `discover_postgres_schema` mais de uma vez para a mesma tabela, procedendo imediatamente à consulta analítica.

---

## 13. Web Chat na Plataforma & Polling REST (Fase 12)

O Support Agent disponibiliza um canal nativo de **Web Chat** para a plataforma web do produto, reutilizando integralmente o pipeline assíncrono no BullMQ e o ciclo de vida de sessões:

- **Envio Assíncrono (`POST /api/web-chat/messages`)**:
  - Protegido por `authMiddleware` (JWT), `tenantRateLimiter`, `tenantGuard('workspaceId')` e `auditLogger`.
  - Valida tamanho e integridade do texto (`1..16000` caracteres), gera `threadId` no padrão `web:<uuid>` quando omitido e suporta deduplicação via header `x-idempotency-key` / `idempotency-key`.
  - Despacha para a fila `message-processing` com `spaceId = web:<workspaceId>` e `source = 'web'`, dispensando cadastro prévio de `SpaceMapping`.
- **Polling REST Incremental (`GET /api/web-chat/:workspaceId/threads/:threadId/messages`)**:
  - Consulta o histórico persistido no `ChatRepository` com suporte a filtros incrementais por cursor de mensagem (`?after=<messageId>`) ou timestamp ISO-8601 (`?since=<ISO-8601>`).
  - Aplica allowlist estrita de papéis (`user` e `assistant`), garantindo que mensagens internas `system` (saídas de ferramentas MCP e avisos do harness) nunca sejam expostas ao navegador.
- **Persistência Defensiva & Ciclo de Vida (`WebChatAdapter` + `SessionTimeoutSweeper`)**:
  - `WebChatAdapter` garante que mensagens de fallback/erro e avisos de inatividade do `SessionTimeoutSweeper` (que reconhece threads `web:`) sejam gravados no `ChatRepository` sem duplicar respostas já persistidas pelo `ProcessAgentResponseUseCase`.

---

## 14. Arquitetura Desacoplada em 3 Camadas, Contratos Canônicos & Estratégias de Agentes (Fase 6.5)

O pipeline de raciocínio e resolução de incidentes passou a separar claramente **execução pura** de **resolução de domínio e estratégias de agentes**:

- **Separação em 3 Camadas**:
  - **Use Cases (`ProcessAgentResponseUseCase`)**: Gerenciam entrada do canal, `SpaceMapping` / `web:`, sessão de investigação e propagação de `correlationId`.
  - **Orquestração (`src/orchestration`)**: Composta por `AgentOrchestrator`, `MemoryContextCoordinator` (STM + LTM + `ContextAssembler`), `AgentDefinitionRegistry` e `ToolEvidenceExtractor`.
  - **Runtime Puro (`src/harness/AgentHarness.ts`)**: Executa exclusivamente o ciclo LLM + Tool Dispatch sobre `AgentDefinition` e `preAssembledContext`, com proteção por testes arquiteturais (`HarnessBoundary.test.ts`).
- **Contratos Canônicos & Cancelamento (`src/domain/contracts/AgentContracts.ts`)**:
  - Padronização de `AgentMessage`, `ToolDefinition`, `AgentExecutionContext`, `AgentExecutionRequest`, `AgentExecutionResult`, `AbortSignal`, status `'cancelled'` / `'max_iterations'` e entrega de mensagens parciais (`partial`).
  - Extração fiel de evidências em `ToolEvidenceExtractor`, populando `EvidenceLedger` apenas a partir de `ToolCallRecord` reais executados com sucesso.
- **Catálogo Multi-Estratégia (`AgentDefinitionRegistry`) & Playbooks Orientados a Domínio**:
  - Registro declarativo de perfis de agente (`support-default`, `sre-investigation`, `incident-triage`, `session-summarizer`) selecionáveis via `agentId` sobre o mesmo runtime puro `AgentHarness`.
  - Expansão do `PlaybookRegistry` com `listIds()` e `getByDomain(domain)` para descoberta dinâmica por domínio.
- **Avaliação Estruturada de Suficiência de Evidências (`EvidenceSufficiencyEvaluator`)**:
  - Analisa as entradas coletadas no `EvidenceLedger` ao fim da execução e gera relatório de suficiência (`high`, `medium`, `low`, `insufficient`) anexado ao resultado da orquestração.


