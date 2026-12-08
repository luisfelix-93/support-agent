import type { ChatContext } from "../ChatContext.js";
import type { ILLMProvider } from "./ILLMProvider.js";
import type { IMCPClient } from "./IMCPClient.js";
import type { ToolCallRecord } from "../AgentRun.js";
import type {
    AgentMessage,
    ToolDefinition,
    AgentExecutionContext,
} from "../contracts/AgentContracts.js";

export type { AgentMessage, ToolDefinition, AgentExecutionContext };

export interface AgentDefinition {
    id: string;
    systemInstructions?: string;
    tools?: Array<ToolDefinition | unknown>;
    metadata?: Record<string, unknown>;
}

export interface AgentRunInput {
    runId?: string;
    correlationId?: string;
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
    correlationId?: string;
    response: string;
    iterations: number;
    toolCalls: ToolCallRecord[];
    status: 'completed' | 'failed' | 'max_iterations' | 'cancelled' | 'timeout';
    partial?: boolean;
    messages?: AgentMessage[];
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

export type AgentExecutionRequest = AgentRunInput;
export type AgentExecutionResult = AgentRunResult;

export interface IAgentHarness {
    run(input: AgentRunInput): Promise<AgentRunResult>;
}
