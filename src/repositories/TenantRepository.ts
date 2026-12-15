import { Collection } from "mongodb";
import { MongoConnection } from "../infrastructure/database/MongoConnection.js";
import { Tenant, type MCPServerConfig } from "../domain/Tenant.js";
import type { LLMConfig } from "../domain/LLMConfig.js";
import { ITenantRepository } from "../domain/ports/ITenantRepository.js";
import type { IEncryptionService } from "../domain/ports/IEncryptionService.js";
import { AESEncryptionService } from "../infrastructure/security/AESEncryptionService.js";

export class TenantRepository implements ITenantRepository {
    private readonly encryptionService: IEncryptionService;

    constructor(encryptionService?: IEncryptionService) {
        this.encryptionService = encryptionService ?? new AESEncryptionService();
    }

    private get collection(): Collection {
        return MongoConnection.getDb().collection("tenants");
    }

    async findByWorkspaceId(workspaceId: string): Promise<Tenant | null> {
        const document = await this.collection.findOne({ workspaceId });
        if (!document) return null;

        // 1. Trata servidores na nova lista multi-MCP (mcpServers)
        let decryptedServers: MCPServerConfig[] = [];
        if (Array.isArray(document.mcpServers) && document.mcpServers.length > 0) {
            decryptedServers = document.mcpServers.map((server: any) => ({
                id: server.id,
                name: server.name ?? server.id,
                url: server.url,
                apiKey: this.decryptSecret(server.apiKey ?? '', 'mcp'),
                domains: Array.isArray(server.domains) ? server.domains : undefined,
                timeoutMs: server.timeoutMs,
                enabled: server.enabled !== false,
            }));
        }

        // 2. Trata configuração legada (mcpConfig) para retrocompatibilidade
        const rawLegacyApiKey = document.mcpConfig?.apiKey ?? '';
        const decryptedLegacyApiKey = this.decryptSecret(rawLegacyApiKey, 'mcp');
        const legacyUrl = document.mcpConfig?.serverUrl ?? document.mcpConfig?.url ?? '';

        // Se não havia lista explícita de servidores, mas há configuração legada, promove-a a servidor default
        if (decryptedServers.length === 0 && legacyUrl) {
            decryptedServers = [{
                id: 'default',
                name: 'Default MCP Server',
                url: legacyUrl,
                apiKey: decryptedLegacyApiKey,
                enabled: true
            }];
        }

        const effectiveLegacyUrl = legacyUrl || (decryptedServers[0]?.url ?? '');
        const effectiveLegacyApiKey = decryptedLegacyApiKey || (decryptedServers[0]?.apiKey ?? '');

        const llmConfig = this.deserializeLlmConfig(document.llmConfig);
        const fallbackLlmConfig = document.fallbackLlmConfig?.provider
            ? this.deserializeLlmConfig(document.fallbackLlmConfig)
            : undefined;

        return new Tenant(
            document.workspaceId,
            llmConfig,
            {
                url: effectiveLegacyUrl,
                apiKey: effectiveLegacyApiKey
            },
            document.isActive,
            decryptedServers,
            fallbackLlmConfig
        );
    }

    async findByWorkspaceIdSafe(workspaceId: string): Promise<Tenant | null> {
        const tenant = await this.findByWorkspaceId(workspaceId);
        if (!tenant) return null;

        const maskedServers: MCPServerConfig[] = (tenant.mcpServers ?? []).map(server => ({
            ...server,
            apiKey: this.maskApiKey(server.apiKey ?? '')
        }));

        const maskedFallbackLlmConfig = tenant.fallbackLlmConfig
            ? this.maskLlmConfig(tenant.fallbackLlmConfig)
            : undefined;

        return new Tenant(
            tenant.workspaceId,
            this.maskLlmConfig(tenant.llmConfig),
            {
                ...tenant.mcpConfig,
                apiKey: this.maskApiKey(tenant.mcpConfig?.apiKey ?? '')
            },
            tenant.isActive,
            maskedServers,
            maskedFallbackLlmConfig
        );
    }

    async save(tenant: Tenant): Promise<void> {
        // Criptografa as API keys de todos os servidores na lista mcpServers
        const encryptedServers: MCPServerConfig[] = (tenant.mcpServers ?? []).map(server => {
            const rawKey = server.apiKey ?? '';
            return {
                ...server,
                apiKey: this.encryptSecret(rawKey, 'mcp')
            };
        });

        // Garante que o campo legado mcpConfig também seja persistido de forma criptografada
        const primaryServer = tenant.mcpServers?.[0];
        const legacyUrl = tenant.mcpConfig?.url || primaryServer?.url || '';
        const rawLegacyKey = tenant.mcpConfig?.apiKey || primaryServer?.apiKey || '';
        const encryptedLegacyApiKey = this.encryptSecret(rawLegacyKey, 'mcp');

        const documentToSave: Record<string, unknown> = {
            workspaceId: tenant.workspaceId,
            llmConfig: this.serializeLlmConfig(tenant.llmConfig),
            mcpConfig: {
                url: legacyUrl,
                apiKey: encryptedLegacyApiKey,
            },
            mcpServers: encryptedServers,
            isActive: tenant.isActive,
        };

        if (tenant.fallbackLlmConfig !== undefined) {
            documentToSave.fallbackLlmConfig = this.serializeLlmConfig(tenant.fallbackLlmConfig);
        }

        await this.collection.updateOne(
            { workspaceId: tenant.workspaceId },
            { $set: documentToSave },
            { upsert: true }
        );
    }

    async updateLlmConfig(
        workspaceId: string,
        llmConfig: LLMConfig,
        fallbackLlmConfig?: LLMConfig | null
    ): Promise<boolean> {
        const setDoc: Record<string, unknown> = {
            llmConfig: this.serializeLlmConfig(llmConfig),
        };
        const updateDoc: Record<string, unknown> = {
            $set: setDoc,
        };

        if (fallbackLlmConfig === null) {
            updateDoc.$unset = { fallbackLlmConfig: '' };
        } else if (fallbackLlmConfig !== undefined) {
            setDoc.fallbackLlmConfig = this.serializeLlmConfig(fallbackLlmConfig);
        }

        const result = await this.collection.updateOne({ workspaceId }, updateDoc);
        return (result.matchedCount ?? 0) > 0;
    }

    private encryptSecret(plainText: string, context: string): string {
        if (!plainText) return '';
        return this.encryptionService.encrypt(plainText, context);
    }

    private decryptSecret(cipherOrPlainText: string, context: string): string {
        if (!cipherOrPlainText) return '';
        try {
            if (cipherOrPlainText.split(':').length === 3) {
                return this.encryptionService.decrypt(cipherOrPlainText, context);
            }
            return cipherOrPlainText;
        } catch {
            return cipherOrPlainText;
        }
    }

    private serializeLlmConfig(config: LLMConfig): LLMConfig {
        const serialized: LLMConfig = {
            provider: config.provider,
        };
        if (config.model !== undefined) {
            serialized.model = config.model;
        }
        if (config.apiKey !== undefined) {
            serialized.apiKey = this.encryptSecret(config.apiKey, 'llm');
        }
        return serialized;
    }

    private deserializeLlmConfig(raw: any): LLMConfig {
        const deserialized: LLMConfig = {
            provider: raw.provider,
        };
        if (raw.model !== undefined) {
            deserialized.model = raw.model;
        }
        if (raw.apiKey !== undefined) {
            deserialized.apiKey = this.decryptSecret(raw.apiKey, 'llm');
        }
        return deserialized;
    }

    private maskLlmConfig(config: LLMConfig): LLMConfig {
        const masked: LLMConfig = {
            provider: config.provider,
        };
        if (config.model !== undefined) {
            masked.model = config.model;
        }
        if (config.apiKey !== undefined) {
            masked.apiKey = this.maskApiKey(config.apiKey);
        }
        return masked;
    }

    private maskApiKey(key: string): string {
        if (!key) return '';
        if (key.length <= 4) return '****';
        return `***...${key.slice(-4)}`;
    }
}