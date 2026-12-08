import { Message, type MessageRole } from "../Message.js";

export interface AgentMessage {
    id: string;
    role: MessageRole;
    content: string;
    timestamp: string;
    toolCallId?: string;
    toolName?: string;
    metadata?: Record<string, unknown>;
}

export interface ToolDefinition {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    serverId?: string;
    metadata?: Record<string, unknown>;
}

export interface AgentExecutionContext {
    tenantId: string;
    workspaceId: string;
    threadId: string;
    sessionId?: string;
    correlationId: string;
    runId?: string;
}

export function toAgentMessage(message: Message): AgentMessage {
    return {
        id: message.id,
        role: message.role,
        content: message.content,
        timestamp: message.timestamp instanceof Date
            ? message.timestamp.toISOString()
            : new Date(message.timestamp).toISOString(),
    };
}

export function fromAgentMessage(message: AgentMessage): Message {
    const parsedDate = new Date(message.timestamp);
    const timestamp = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;
    return new Message(message.id, message.role, message.content, timestamp);
}

export function normalizeToolDefinition(raw: unknown): ToolDefinition | null {
    if (!raw || typeof raw !== 'object') {
        return null;
    }

    const record = raw as Record<string, unknown>;
    if (typeof record.name !== 'string' || record.name.trim() === '') {
        return null;
    }

    const name = record.name.trim();
    const separatorIndex = name.indexOf('__');
    const inferredServerId = separatorIndex > 0 ? name.slice(0, separatorIndex) : undefined;

    const schemaCandidate = record.inputSchema ?? record.parameters;
    const inputSchema = schemaCandidate && typeof schemaCandidate === 'object' && !Array.isArray(schemaCandidate)
        ? (schemaCandidate as Record<string, unknown>)
        : undefined;

    const metadata = record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
        ? (record.metadata as Record<string, unknown>)
        : undefined;

    return {
        name,
        description: typeof record.description === 'string' ? record.description : undefined,
        inputSchema,
        serverId: typeof record.serverId === 'string' ? record.serverId : inferredServerId,
        metadata,
    };
}
