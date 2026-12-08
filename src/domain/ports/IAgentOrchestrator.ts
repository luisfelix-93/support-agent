import type { ChatContext } from "../ChatContext.js";
import type { ILLMProvider } from "./ILLMProvider.js";
import type { IMCPClient } from "./IMCPClient.js";
import type { AgentRunResult } from "./IAgentHarness.js";
import type { SessionSummary } from "../workflows/SessionSummary.js";

export interface AgentOrchestrationInput {
    tenantId: string;
    workspaceId: string;
    threadId: string;
    sessionId?: string;
    userMessage: string;
    context: ChatContext;
    llmProvider: ILLMProvider;
    mcpClient: IMCPClient;
    signal?: AbortSignal;
}

export interface AgentOrchestrationResult {
    runResult: AgentRunResult;
    responseText: string;
    hadSummary: boolean;
    extractedSummary: SessionSummary | null;
    playbookIds?: string[];
}

export interface IAgentOrchestrator {
    resolve(input: AgentOrchestrationInput): Promise<AgentOrchestrationResult>;
}
