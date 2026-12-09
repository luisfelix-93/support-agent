import { describe, it, expect } from 'vitest';
import { AgentDefinitionRegistry } from './AgentDefinitionRegistry.js';

describe('AgentDefinitionRegistry', () => {
    it('createDefault deve registrar os perfis padrão do Support Agent', () => {
        const registry = AgentDefinitionRegistry.createDefault();

        expect(registry.has('support-default')).toBe(true);
        expect(registry.has('sre-investigation')).toBe(true);
        expect(registry.has('incident-triage')).toBe(true);
        expect(registry.has('session-summarizer')).toBe(true);
        expect(registry.listIds()).toEqual([
            'support-default',
            'sre-investigation',
            'incident-triage',
            'session-summarizer',
        ]);
    });

    it('deve resolver support-default e sre-investigation preservando instruções, tools e metadata', () => {
        const registry = AgentDefinitionRegistry.createDefault();
        const def = registry.resolve('sre-investigation', {
            systemInstructions: 'DIRETRIZ SRE',
            tools: [{ name: 'query_logs' }],
            metadata: { playbookIds: ['api-error'] },
        });

        expect(def).toEqual({
            id: 'sre-investigation',
            systemInstructions: 'DIRETRIZ SRE',
            tools: [{ name: 'query_logs' }],
            metadata: { playbookIds: ['api-error'] },
        });
    });

    it('deve resolver incident-triage com diretriz de triagem e session-summarizer sem ferramentas', () => {
        const registry = AgentDefinitionRegistry.createDefault();

        const triage = registry.resolve('incident-triage', {
            tools: [{ name: 'get_pod_status' }],
            metadata: { source: 'web' },
        });
        expect(triage.id).toBe('incident-triage');
        expect(triage.systemInstructions).toContain('TRIAGEM DE INCIDENTES');
        expect(triage.tools).toEqual([{ name: 'get_pod_status' }]);
        expect(triage.metadata).toEqual({ source: 'web', specialization: 'incident-triage' });

        const summarizer = registry.resolve('session-summarizer', {
            tools: [{ name: 'should_not_be_exposed' }],
            systemInstructions: 'Contexto extra',
        });
        expect(summarizer.id).toBe('session-summarizer');
        expect(summarizer.tools).toEqual([]);
        expect(summarizer.systemInstructions).toContain('SÍNTESE EXECUTIVA DE SESSÃO');
        expect(summarizer.systemInstructions).toContain('Contexto extra');
    });

    it('deve permitir registrar definições customizadas e lançar erro para id inexistente ou inválido', () => {
        const registry = new AgentDefinitionRegistry();
        registry.register('custom-agent', (ctx) => ({
            id: 'custom-agent',
            systemInstructions: ctx.systemInstructions ?? 'CUSTOM',
            tools: [],
        }));

        expect(registry.has('custom-agent')).toBe(true);
        expect(registry.resolve('custom-agent').systemInstructions).toBe('CUSTOM');

        expect(() => registry.resolve('missing-agent')).toThrow(
            'Definição de agente não encontrada para id "missing-agent".'
        );
        expect(() => registry.register('   ', () => ({ id: 'x' }))).toThrow(
            'AgentDefinition id inválido.'
        );
    });
});
