import type { ChatContext } from "../ChatContext.js";
import type { ILLMProvider } from "./ILLMProvider.js";
import type { IMCPClient } from "./IMCPClient.js";
import type { AgentRunResult } from "./IAgentHarness.js";
import type { SessionSummary } from "../workflows/SessionSummary.js";
import type { EvidenceLedger } from "../workflows/EvidenceLedger.js";
import type { EvidenceSufficiencyReport } from "../workflows/EvidenceSufficiencyEvaluator.js";

export interface AgentOrchestrationInput {
    correlationId?: string;
    runId?: string;
    agentId?: string;
    tenantId: string;
    workspaceId: string;
    threadId: string;
    sessionId?: string;
    userMessage: string;
    context: ChatContext;
    llmProvider: ILLMProvider;
    mcpClient: IMCPClient;
    evidenceLedger?: EvidenceLedger;
    signal?: AbortSignal;
}

export interface AgentOrchestrationResult {
    correlationId: string;
    runResult: AgentRunResult;
    responseText: string;
    hadSummary: boolean;
    extractedSummary: SessionSummary | null;
    playbookIds?: string[];
    evidenceSufficiency?: EvidenceSufficiencyReport;
}

export interface IAgentOrchestrator {
    resolve(input: AgentOrchestrationInput): Promise<AgentOrchestrationResult>;
}
