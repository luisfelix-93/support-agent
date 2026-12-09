import { describe, it, expect } from 'vitest';
import { Message } from '../Message.js';
import {
    toAgentMessage,
    fromAgentMessage,
    normalizeToolDefinition,
    type AgentMessage,
} from './AgentContracts.js';

describe('AgentContracts', () => {
    it('deve serializar e desserializar AgentMessage preservando campos e ordem das mensagens', () => {
        const m1 = new Message('msg-1', 'system', 'Instruções', new Date('2026-12-08T10:00:00.000Z'));
        const m2 = new Message('msg-2', 'user', 'Qual o status da API?', new Date('2026-12-08T10:00:05.000Z'));
        const m3 = new Message('msg-3', 'assistant', 'API saudável.', new Date('2026-12-08T10:00:10.000Z'));

        const serialized = JSON.stringify([m1, m2, m3].map(toAgentMessage));
        const parsed = JSON.parse(serialized) as AgentMessage[];
        const restored = parsed.map(fromAgentMessage);

        expect(restored).toHaveLength(3);
        expect(restored.map(m => m.id)).toEqual(['msg-1', 'msg-2', 'msg-3']);
        expect(restored.map(m => m.role)).toEqual(['system', 'user', 'assistant']);
        expect(restored.map(m => m.content)).toEqual(['Instruções', 'Qual o status da API?', 'API saudável.']);
        expect(restored[1].timestamp).toBeInstanceOf(Date);
        expect(restored[1].timestamp.toISOString()).toBe('2026-12-08T10:00:05.000Z');
    });

    it('deve normalizar ToolDefinition válida incluindo serverId namespaced e rejeitar entradas inválidas', () => {
        const valid = normalizeToolDefinition({
            name: 'k8s__get_pods',
            description: 'Lista pods do cluster',
            parameters: { type: 'object', properties: { namespace: { type: 'string' } } },
        });

        expect(valid).toEqual({
            name: 'k8s__get_pods',
            description: 'Lista pods do cluster',
            inputSchema: { type: 'object', properties: { namespace: { type: 'string' } } },
            serverId: 'k8s',
            metadata: undefined,
        });

        const explicitServer = normalizeToolDefinition({
            name: 'query_logs',
            serverId: 'observability',
            inputSchema: { type: 'object' },
            metadata: { risk: 'READ_ONLY' },
        });

        expect(explicitServer).toEqual({
            name: 'query_logs',
            description: undefined,
            inputSchema: { type: 'object' },
            serverId: 'observability',
            metadata: { risk: 'READ_ONLY' },
        });

        expect(normalizeToolDefinition(null)).toBeNull();
        expect(normalizeToolDefinition('not-an-object')).toBeNull();
        expect(normalizeToolDefinition({ name: '   ' })).toBeNull();
        expect(normalizeToolDefinition({})).toBeNull();
    });
});
