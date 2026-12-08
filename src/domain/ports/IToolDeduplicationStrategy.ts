export interface ToolCallDescriptor {
    name: string;
    parameters?: Record<string, unknown>;
}

export interface IToolDeduplicationStrategy {
    getTargetKey(toolCall: ToolCallDescriptor): string;
}
