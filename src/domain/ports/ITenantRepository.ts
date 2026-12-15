import type { Tenant } from "../Tenant.js";
import type { LLMConfig } from "../LLMConfig.js";

export interface ITenantRepository {
    findByWorkspaceId(workspaceId: string): Promise<Tenant | null>;
    findByWorkspaceIdSafe?(workspaceId: string): Promise<Tenant | null>;
    save(tenant: Tenant): Promise<void>;
    updateLlmConfig(
        workspaceId: string,
        llmConfig: LLMConfig,
        fallbackLlmConfig?: LLMConfig | null
    ): Promise<boolean>;
}