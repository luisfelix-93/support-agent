import type { AgentDefinition } from "../domain/ports/IAgentHarness.js";

export interface AgentDefinitionContext {
    systemInstructions?: string;
    tools?: unknown[];
    metadata?: Record<string, unknown>;
}

export type AgentDefinitionFactory = (ctx: AgentDefinitionContext) => AgentDefinition;

const INCIDENT_TRIAGE_INSTRUCTIONS = `[DIRETRIZ DE TRIAGEM DE INCIDENTES]
Você é um agente especializado em triagem inicial read-only de incidentes operacionais.
1. Identifique o serviço, componente ou recurso afetado e a janela temporal relatada.
2. Classifique a severidade preliminar (SEV1, SEV2, SEV3 ou SEV4) com base no impacto descrito.
3. Indique o domínio investigativo mais provável (api, latency, kubernetes ou database).
4. Não execute ações destrutivas; utilize apenas ferramentas de leitura quando necessário para confirmar o escopo inicial.`;

const SESSION_SUMMARIZER_INSTRUCTIONS = `[DIRETRIZ DE SÍNTESE EXECUTIVA DE SESSÃO]
Você é um agente especializado exclusivamente em consolidação executiva de investigações já realizadas.
1. Não solicite novas ferramentas externas.
2. Sintetize de forma objetiva os fatos, logs, métricas e hipóteses presentes no histórico e nas evidências da sessão.
3. Destaque explicitamente lacunas caso alguma evidência permaneça inconclusiva.`;

export class AgentDefinitionRegistry {
    private readonly factories = new Map<string, AgentDefinitionFactory>();

    register(id: string, factory: AgentDefinitionFactory): void {
        if (!id || id.trim() === '') {
            throw new Error('AgentDefinition id inválido.');
        }
        this.factories.set(id, factory);
    }

    has(id: string): boolean {
        return this.factories.has(id);
    }

    listIds(): string[] {
        return Array.from(this.factories.keys());
    }

    resolve(id: string, ctx: AgentDefinitionContext = {}): AgentDefinition {
        const factory = this.factories.get(id);
        if (!factory) {
            throw new Error(`Definição de agente não encontrada para id "${id}".`);
        }
        return factory(ctx);
    }

    static createDefault(): AgentDefinitionRegistry {
        const registry = new AgentDefinitionRegistry();

        registry.register('support-default', (ctx) => ({
            id: 'support-default',
            systemInstructions: ctx.systemInstructions,
            tools: ctx.tools,
            metadata: ctx.metadata,
        }));

        registry.register('sre-investigation', (ctx) => ({
            id: 'sre-investigation',
            systemInstructions: ctx.systemInstructions,
            tools: ctx.tools,
            metadata: ctx.metadata,
        }));

        registry.register('incident-triage', (ctx) => ({
            id: 'incident-triage',
            systemInstructions: ctx.systemInstructions
                ? `${INCIDENT_TRIAGE_INSTRUCTIONS}\n\n${ctx.systemInstructions}`
                : INCIDENT_TRIAGE_INSTRUCTIONS,
            tools: ctx.tools ?? [],
            metadata: {
                ...ctx.metadata,
                specialization: 'incident-triage',
            },
        }));

        registry.register('session-summarizer', (ctx) => ({
            id: 'session-summarizer',
            systemInstructions: ctx.systemInstructions
                ? `${SESSION_SUMMARIZER_INSTRUCTIONS}\n\n${ctx.systemInstructions}`
                : SESSION_SUMMARIZER_INSTRUCTIONS,
            tools: [],
            metadata: {
                ...ctx.metadata,
                specialization: 'session-summarizer',
            },
        }));

        return registry;
    }
}
