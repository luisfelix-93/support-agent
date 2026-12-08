import type { ChatContext } from "../ChatContext.js";
import type { ILLMProvider } from "./ILLMProvider.js";
import type { IMCPClient } from "./IMCPClient.js";
import type { ToolCallRecord } from "../AgentRun.js";

export interface AgentDefinition {
    id: string;
    systemInstructions?: string;
    tools?: unknown[];
    metadata?: Record<string, unknown>;
}

export interface AgentRunInput {
    tenantId: string;
    workspaceId: string;
    threadId: string;
    userMessage: string;
    context: ChatContext;
    llmProvider: ILLMProvider;
    mcpClient: IMCPClient;
    agent?: AgentDefinition;
    tools?: any[];
    systemInstructions?: string;
    preAssembledContext?: boolean;
    sessionId?: string;
    signal?: AbortSignal;
    metadata?: Record<string, unknown>;
}

export interface AgentRunResult {
    runId: string;
    response: string;
    iterations: number;
    toolCalls: ToolCallRecord[];
    status: 'completed' | 'failed' | 'max_iterations' | 'cancelled' | 'timeout';
    durationMs: number;
    error?: string;
    metadata?: Record<string, unknown>;
    tokens?: {
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        costUsd: number;
    };
}

export interface IAgentHarness {
    run(input: AgentRunInput): Promise<AgentRunResult>;
}
