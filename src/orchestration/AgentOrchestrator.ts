import crypto from "crypto";
import type {
    IAgentOrchestrator,
    AgentOrchestrationInput,
    AgentOrchestrationResult,
} from "../domain/ports/IAgentOrchestrator.js";
import type { IAgentHarness } from "../domain/ports/IAgentHarness.js";
import type { ToolFilterOptions } from "../domain/ports/IMCPClient.js";
import type { InvestigationEngine } from "../domain/workflows/InvestigationEngine.js";
import type { SessionSummary } from "../domain/workflows/SessionSummary.js";
import type { MemoryContextCoordinator } from "./MemoryContextCoordinator.js";
import { ToolEvidenceExtractor } from "./ToolEvidenceExtractor.js";
import { AgentDefinitionRegistry } from "./AgentDefinitionRegistry.js";
import {
    EvidenceSufficiencyEvaluator,
    type EvidenceSufficiencyReport,
} from "../domain/workflows/EvidenceSufficiencyEvaluator.js";
import { logger } from "../config/logger.js";

const log = logger.child({ module: 'AgentOrchestrator' });

export class AgentOrchestrator implements IAgentOrchestrator {
    constructor(
        private readonly harness: IAgentHarness,
        private readonly memoryCoordinator?: MemoryContextCoordinator,
        private readonly investigationEngine?: InvestigationEngine,
        private readonly evidenceExtractor: ToolEvidenceExtractor = new ToolEvidenceExtractor(),
        private readonly agentDefinitionRegistry: AgentDefinitionRegistry = AgentDefinitionRegistry.createDefault(),
        private readonly evidenceSufficiencyEvaluator: EvidenceSufficiencyEvaluator = new EvidenceSufficiencyEvaluator()
    ) {}

    async resolve(input: AgentOrchestrationInput): Promise<AgentOrchestrationResult> {
        const correlationId = input.correlationId ?? crypto.randomUUID();
        const runId = input.runId ?? crypto.randomUUID();

        if (input.signal?.aborted) {
            const runResult = await this.harness.run({
                ...input,
                runId,
                correlationId,
            });
            return {
                correlationId,
                runResult,
                responseText: runResult.response,
                hadSummary: false,
                extractedSummary: null,
            };
        }

        // 1. Avaliação de Playbooks investigativos
        const investigationPlan = this.investigationEngine?.evaluate(input.userMessage, input.context) ?? null;

        // 2. Descoberta contextual de ferramentas no MCP
        let mcpTools: any[] = [];
        try {
            const filterOptions: ToolFilterOptions = {};
            if (investigationPlan?.domains && investigationPlan.domains.length > 0) {
                filterOptions.domains = investigationPlan.domains;
            }
            if (investigationPlan?.playbookIds && investigationPlan.playbookIds.length > 0) {
                filterOptions.playbookIds = investigationPlan.playbookIds;
            }
            const toolsResponse = await input.mcpClient.listTools(
                Object.keys(filterOptions).length > 0 ? filterOptions : undefined
            );
            mcpTools = toolsResponse.tools || [];
        } catch (toolsError) {
            log.error({ err: toolsError }, 'Erro ao obter ferramentas do MCP.');
        }

        // 3. Preparação de contexto e memória (Memory 2.0)
        let executionContext = input.context;
        let memoriesInjected = 0;
        let contextUtilization = 0;

        if (this.memoryCoordinator) {
            const prepared = await this.memoryCoordinator.prepareContext({
                correlationId,
                tenantId: input.tenantId,
                workspaceId: input.workspaceId,
                userMessage: input.userMessage,
                context: input.context,
                systemInstructions: investigationPlan?.systemInstructions,
            });
            executionContext = prepared.assembledContext;
            memoriesInjected = prepared.memoriesInjected;
            contextUtilization = prepared.contextUtilization;
        }

        // 4. Montagem declarativa da definição de agente via Registry
        const metadata: Record<string, unknown> = {
            memoriesInjected,
            contextUtilization,
        };
        if (investigationPlan?.playbookIds) {
            metadata.playbookIds = investigationPlan.playbookIds;
        }

        const targetAgentId = input.agentId ?? (investigationPlan ? 'sre-investigation' : 'support-default');
        const agent = this.agentDefinitionRegistry.resolve(targetAgentId, {
            systemInstructions: investigationPlan?.systemInstructions,
            tools: mcpTools,
            metadata,
        });

        // 5. Execução pura no AgentHarness
        const runResult = await this.harness.run({
            runId,
            correlationId,
            tenantId: input.tenantId,
            workspaceId: input.workspaceId,
            threadId: input.threadId,
            sessionId: input.sessionId,
            userMessage: input.userMessage,
            context: executionContext,
            llmProvider: input.llmProvider,
            mcpClient: input.mcpClient,
            agent,
            tools: agent.tools as any[] | undefined,
            systemInstructions: agent.systemInstructions,
            preAssembledContext: Boolean(this.memoryCoordinator),
            signal: input.signal,
            metadata: agent.metadata,
        });

        // 6. Persistência de short-term memory e promoção assíncrona
        if (this.memoryCoordinator && runResult.response && runResult.status !== 'failed' && runResult.status !== 'cancelled') {
            await this.memoryCoordinator.persistTurnMemory({
                tenantId: input.tenantId,
                workspaceId: input.workspaceId,
                threadId: input.threadId,
                assembledContext: executionContext,
                finalResponseText: runResult.response,
                status: runResult.status,
            });
        }

        // 7. Extração de evidências de domínio e avaliação de suficiência
        let evidenceSufficiency: EvidenceSufficiencyReport | undefined;
        if (input.evidenceLedger) {
            if (runResult.toolCalls.length > 0) {
                this.evidenceExtractor.extractToLedger(runResult.toolCalls, input.evidenceLedger);
            }
            evidenceSufficiency = this.evidenceSufficiencyEvaluator.evaluate(
                input.evidenceLedger,
                investigationPlan?.playbookIds
            );
        }

        // 8. Pós-processamento de domínio (SessionSummary)
        let responseText = runResult.response;
        let hadSummary = false;
        let extractedSummary: SessionSummary | null = null;

        if (this.investigationEngine && responseText) {
            hadSummary = typeof this.investigationEngine.hasSessionSummary === 'function'
                ? this.investigationEngine.hasSessionSummary(responseText)
                : false;

            extractedSummary = typeof this.investigationEngine.extractSessionSummary === 'function'
                ? this.investigationEngine.extractSessionSummary(
                    responseText,
                    runResult.runId,
                    investigationPlan?.playbookIds
                )
                : null;

            if (typeof this.investigationEngine.stripSessionSummary === 'function') {
                responseText = this.investigationEngine.stripSessionSummary(responseText);
            }
        }

        return {
            correlationId,
            runResult,
            responseText,
            hadSummary,
            extractedSummary,
            playbookIds: investigationPlan?.playbookIds,
            evidenceSufficiency,
        };
    }
}
