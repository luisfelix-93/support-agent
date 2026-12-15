import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TenantRepository } from './TenantRepository.js';
import { Tenant, type MCPServerConfig } from '../domain/Tenant.js';
import type { IEncryptionService } from '../domain/ports/IEncryptionService.js';
import { MongoConnection } from '../infrastructure/database/MongoConnection.js';

vi.mock('../infrastructure/database/MongoConnection.js', () => ({
    MongoConnection: {
        getDb: vi.fn(),
    },
}));

describe('TenantRepository', () => {
    let mockCollection: any;
    let mockEncryptionService: IEncryptionService;
    let repository: TenantRepository;

    const dummyTenant = new Tenant(
        'ws-acme',
        { provider: 'openai', apiKey: 'sk-llm-secret', model: 'gpt-4o' },
        { url: 'https://mcp.acme.com', apiKey: 'mcp-secret-12345678' },
        true
    );

    beforeEach(() => {
        vi.clearAllMocks();

        mockCollection = {
            findOne: vi.fn(),
            updateOne: vi.fn().mockResolvedValue({ acknowledged: true }),
        };

        vi.mocked(MongoConnection.getDb).mockReturnValue({
            collection: vi.fn().mockReturnValue(mockCollection),
        } as any);

        mockEncryptionService = {
            encrypt: vi.fn().mockImplementation((text: string, context?: string) => `enc:${context}:${text}`),
            decrypt: vi.fn().mockImplementation((cipher: string) => {
                const parts = cipher.split(':');
                return parts[parts.length - 1];
            }),
        };

        repository = new TenantRepository(mockEncryptionService);
    });

    describe('save', () => {
        it('deve criptografar mcpConfig.apiKey usando contexto "mcp" e llmConfig.apiKey usando contexto "llm" ao salvar', async () => {
            await repository.save(dummyTenant);

            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-llm-secret', 'llm');
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('mcp-secret-12345678', 'mcp');
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-acme' },
                {
                    $set: {
                        workspaceId: 'ws-acme',
                        llmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o',
                            apiKey: 'enc:llm:sk-llm-secret',
                        },
                        mcpConfig: {
                            url: 'https://mcp.acme.com',
                            apiKey: 'enc:mcp:mcp-secret-12345678',
                        },
                        mcpServers: [
                            {
                                id: 'default',
                                name: 'Default MCP Server',
                                url: 'https://mcp.acme.com',
                                apiKey: 'enc:mcp:mcp-secret-12345678',
                                enabled: true,
                            }
                        ],
                        isActive: true,
                    },
                },
                { upsert: true }
            );
        });

        it('deve salvar apiKey vazia sem chamar encrypt se apiKey não for informada', async () => {
            const tenantWithoutApiKey = new Tenant(
                'ws-no-mcp',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.acme.com', apiKey: '' },
                true
            );

            await repository.save(tenantWithoutApiKey);

            expect(mockEncryptionService.encrypt).not.toHaveBeenCalled();
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-no-mcp' },
                expect.objectContaining({
                    $set: expect.objectContaining({
                        llmConfig: {
                            provider: 'github-copilot',
                            model: 'gpt-4o',
                        },
                        mcpConfig: {
                            url: 'https://mcp.acme.com',
                            apiKey: '',
                        },
                    }),
                }),
                { upsert: true }
            );
        });

        it('deve criptografar fallbackLlmConfig com contexto "llm" quando definido e preservar apiKey vazia sem encrypt', async () => {
            const tenantWithFallback = new Tenant(
                'ws-fallback',
                { provider: 'github-copilot', model: 'gpt-4o' },
                { url: 'https://mcp.acme.com', apiKey: '' },
                true,
                undefined,
                { provider: 'openai', apiKey: 'sk-fallback-key', model: 'gpt-4o-mini' }
            );

            await repository.save(tenantWithFallback);

            expect(mockEncryptionService.encrypt).toHaveBeenCalledTimes(1);
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-fallback-key', 'llm');
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-fallback' },
                {
                    $set: expect.objectContaining({
                        llmConfig: {
                            provider: 'github-copilot',
                            model: 'gpt-4o',
                        },
                        fallbackLlmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o-mini',
                            apiKey: 'enc:llm:sk-fallback-key',
                        },
                    }),
                },
                { upsert: true }
            );
        });

        it('deve criptografar llmConfig.apiKey e fallbackLlmConfig.apiKey com contexto "llm" quando ambos definidos', async () => {
            const tenantWithBothKeys = new Tenant(
                'ws-both-llm',
                { provider: 'openai', apiKey: 'sk-primary-key', model: 'gpt-4o' },
                { url: 'https://mcp.acme.com', apiKey: '' },
                true,
                undefined,
                { provider: 'anthropic', apiKey: 'sk-backup-key', model: 'claude-3-5-sonnet' }
            );

            await repository.save(tenantWithBothKeys);

            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-primary-key', 'llm');
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-backup-key', 'llm');
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-both-llm' },
                {
                    $set: expect.objectContaining({
                        llmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o',
                            apiKey: 'enc:llm:sk-primary-key',
                        },
                        fallbackLlmConfig: {
                            provider: 'anthropic',
                            model: 'claude-3-5-sonnet',
                            apiKey: 'enc:llm:sk-backup-key',
                        },
                    }),
                },
                { upsert: true }
            );
        });

        it('não deve chamar encrypt quando llmConfig.apiKey for string vazia', async () => {
            const tenantEmptyLlmKey = new Tenant(
                'ws-empty-llm-key',
                { provider: 'openai', apiKey: '', model: 'gpt-4o' },
                { url: 'https://mcp.acme.com', apiKey: '' },
                true
            );

            await repository.save(tenantEmptyLlmKey);

            expect(mockEncryptionService.encrypt).not.toHaveBeenCalled();
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-empty-llm-key' },
                {
                    $set: expect.objectContaining({
                        llmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o',
                            apiKey: '',
                        },
                    }),
                },
                { upsert: true }
            );
        });

        it('deve salvar e criptografar cada servidor na lista mcpServers', async () => {
            const multiServers: MCPServerConfig[] = [
                { id: 'k8s', name: 'Kubernetes MCP', url: 'https://k8s.acme.com', apiKey: 'k8s-secret-key', domains: ['kubernetes'] },
                { id: 'loki', name: 'Loki MCP', url: 'https://loki.acme.com', apiKey: 'loki-secret-key', domains: ['observability'] },
            ];

            const multiTenant = new Tenant(
                'ws-multi',
                dummyTenant.llmConfig,
                { url: 'https://k8s.acme.com', apiKey: 'k8s-secret-key' },
                true,
                multiServers
            );

            await repository.save(multiTenant);

            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('k8s-secret-key', 'mcp');
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('loki-secret-key', 'mcp');

            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-multi' },
                {
                    $set: expect.objectContaining({
                        workspaceId: 'ws-multi',
                        mcpServers: [
                            expect.objectContaining({
                                id: 'k8s',
                                apiKey: 'enc:mcp:k8s-secret-key',
                            }),
                            expect.objectContaining({
                                id: 'loki',
                                apiKey: 'enc:mcp:loki-secret-key',
                            }),
                        ],
                    }),
                },
                { upsert: true }
            );
        });
    });

    describe('findByWorkspaceId', () => {
        it('deve retornar null se o tenant não for encontrado', async () => {
            mockCollection.findOne.mockResolvedValue(null);

            const result = await repository.findByWorkspaceId('ws-nonexistent');

            expect(result).toBeNull();
            expect(mockCollection.findOne).toHaveBeenCalledWith({ workspaceId: 'ws-nonexistent' });
        });

        it('deve descriptografar mcpConfig.apiKey ao carregar do banco', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: 'iv:tag:encrypted-mcp-key',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-acme');

            expect(result).not.toBeNull();
            expect(mockEncryptionService.decrypt).toHaveBeenCalledWith('iv:tag:encrypted-mcp-key', 'mcp');
            expect(result?.mcpConfig.apiKey).toBe('encrypted-mcp-key');
            expect(result?.mcpServers).toHaveLength(1);
            expect(result?.mcpServers[0].apiKey).toBe('encrypted-mcp-key');
        });

        it('deve carregar e descriptografar múltiplos servidores MCP salvos em mcpServers', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme-multi',
                llmConfig: dummyTenant.llmConfig,
                mcpServers: [
                    { id: 'k8s', name: 'K8s', url: 'https://k8s.io', apiKey: 'iv:tag:secret-k8s', domains: ['k8s'] },
                    { id: 'db', name: 'DB', url: 'https://db.io', apiKey: 'iv:tag:secret-db', domains: ['database'] },
                ],
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-acme-multi');

            expect(result).not.toBeNull();
            expect(result?.mcpServers).toHaveLength(2);
            expect(result?.mcpServers[0].id).toBe('k8s');
            expect(result?.mcpServers[0].apiKey).toBe('secret-k8s');
            expect(result?.mcpServers[1].id).toBe('db');
            expect(result?.mcpServers[1].apiKey).toBe('secret-db');
        });

        it('deve suportar campo legado mcpConfig.serverUrl', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    serverUrl: 'https://legacy-mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-acme');

            expect(result?.mcpConfig.url).toBe('https://legacy-mcp.acme.com');
            expect(result?.mcpServers[0].url).toBe('https://legacy-mcp.acme.com');
        });

        it('deve retornar o texto plano se a apiKey não tiver o formato cifrado de 3 partes', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: 'plaintext-unencrypted-key',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-acme');

            expect(mockEncryptionService.decrypt).not.toHaveBeenCalled();
            expect(result?.mcpConfig.apiKey).toBe('plaintext-unencrypted-key');
            expect(result?.llmConfig.apiKey).toBe('sk-llm-secret');
        });

        it('deve descriptografar llmConfig.apiKey e fallbackLlmConfig.apiKey usando contexto "llm"', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-llm-enc',
                llmConfig: {
                    provider: 'openai',
                    model: 'gpt-4o',
                    apiKey: 'iv:tag:secret-llm-key',
                },
                fallbackLlmConfig: {
                    provider: 'anthropic',
                    model: 'claude-3-5-sonnet',
                    apiKey: 'iv:tag:secret-fallback-key',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-llm-enc');

            expect(mockEncryptionService.decrypt).toHaveBeenCalledWith('iv:tag:secret-llm-key', 'llm');
            expect(mockEncryptionService.decrypt).toHaveBeenCalledWith('iv:tag:secret-fallback-key', 'llm');
            expect(result?.llmConfig).toEqual({
                provider: 'openai',
                model: 'gpt-4o',
                apiKey: 'secret-llm-key',
            });
            expect(result?.fallbackLlmConfig).toEqual({
                provider: 'anthropic',
                model: 'claude-3-5-sonnet',
                apiKey: 'secret-fallback-key',
            });
        });

        it('deve manter llmConfig.apiKey e fallbackLlmConfig.apiKey em texto plano para retrocompatibilidade sem chamar decrypt', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-llm-plain',
                llmConfig: {
                    provider: 'openai',
                    model: 'gpt-4o',
                    apiKey: 'plain-primary-key',
                },
                fallbackLlmConfig: {
                    provider: 'deepseek',
                    model: 'deepseek-chat',
                    apiKey: 'plain-fallback-key',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-llm-plain');

            expect(mockEncryptionService.decrypt).not.toHaveBeenCalled();
            expect(result?.llmConfig.apiKey).toBe('plain-primary-key');
            expect(result?.fallbackLlmConfig?.apiKey).toBe('plain-fallback-key');
        });

        it('deve retornar valor original se decryptSecret falhar em chave malformada de 3 partes', async () => {
            vi.mocked(mockEncryptionService.decrypt).mockImplementationOnce(() => {
                throw new Error('decrypt failed');
            });

            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-bad-cipher',
                llmConfig: {
                    provider: 'openai',
                    apiKey: 'bad:cipher:value',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceId('ws-bad-cipher');

            expect(result?.llmConfig.apiKey).toBe('bad:cipher:value');
        });
    });

    describe('findByWorkspaceIdSafe', () => {
        it('deve retornar null se o tenant não for encontrado', async () => {
            mockCollection.findOne.mockResolvedValue(null);

            const result = await repository.findByWorkspaceIdSafe('ws-nonexistent');

            expect(result).toBeNull();
        });

        it('deve retornar o tenant com mcpConfig.apiKey mascarada com os últimos 4 caracteres', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: 'iv:tag:secret-12345678',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-acme');

            expect(result).not.toBeNull();
            expect(result?.workspaceId).toBe('ws-acme');
            expect(result?.mcpConfig.apiKey).toBe('***...5678');
            expect(result?.mcpServers[0].apiKey).toBe('***...5678');
        });

        it('deve mascarar múltiplos servidores MCP em mcpServers', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-multi',
                llmConfig: dummyTenant.llmConfig,
                mcpServers: [
                    { id: 'k8s', name: 'K8s', url: 'https://k8s.io', apiKey: 'iv:tag:1234' },
                    { id: 'loki', name: 'Loki', url: 'https://loki.io', apiKey: 'iv:tag:long-secret-9999' }
                ],
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-multi');

            expect(result).not.toBeNull();
            expect(result?.mcpServers).toHaveLength(2);
            expect(result?.mcpServers[0].apiKey).toBe('****');
            expect(result?.mcpServers[1].apiKey).toBe('***...9999');
        });

        it('deve mascarar como **** quando a chave possuir 4 caracteres ou menos', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: 'iv:tag:abc',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-acme');

            expect(result?.mcpConfig.apiKey).toBe('****');
        });

        it('deve retornar string vazia se a apiKey estiver vazia', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-acme',
                llmConfig: dummyTenant.llmConfig,
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-acme');

            expect(result?.mcpConfig.apiKey).toBe('');
            expect(result?.llmConfig.apiKey).toBe('***...cret');
        });

        it('deve mascarar llmConfig.apiKey e fallbackLlmConfig.apiKey mantendo undefined quando ausente', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-safe-llm',
                llmConfig: {
                    provider: 'github-copilot',
                    model: 'gpt-4o',
                },
                fallbackLlmConfig: {
                    provider: 'openai',
                    model: 'gpt-4o-mini',
                    apiKey: 'iv:tag:sk-fallback-9876',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-safe-llm');

            expect(result?.llmConfig).toEqual({
                provider: 'github-copilot',
                model: 'gpt-4o',
            });
            expect(result?.llmConfig.apiKey).toBeUndefined();
            expect(result?.fallbackLlmConfig).toEqual({
                provider: 'openai',
                model: 'gpt-4o-mini',
                apiKey: '***...9876',
            });
        });

        it('deve mascarar llmConfig.apiKey e fallbackLlmConfig.apiKey com <= 4 caracteres como ****', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-safe-short',
                llmConfig: {
                    provider: 'openai',
                    apiKey: 'iv:tag:abcd',
                },
                fallbackLlmConfig: {
                    provider: 'anthropic',
                    apiKey: 'iv:tag:xy',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-safe-short');

            expect(result?.llmConfig.apiKey).toBe('****');
            expect(result?.fallbackLlmConfig?.apiKey).toBe('****');
        });

        it('deve retornar string vazia para apiKey vazia e undefined quando ausente em llmConfig e fallbackLlmConfig', async () => {
            mockCollection.findOne.mockResolvedValue({
                workspaceId: 'ws-safe-empty',
                llmConfig: {
                    provider: 'openai',
                    apiKey: '',
                },
                fallbackLlmConfig: {
                    provider: 'github-copilot',
                    model: 'gpt-4o',
                },
                mcpConfig: {
                    url: 'https://mcp.acme.com',
                    apiKey: '',
                },
                isActive: true,
            });

            const result = await repository.findByWorkspaceIdSafe('ws-safe-empty');

            expect(result?.llmConfig.apiKey).toBe('');
            expect(result?.fallbackLlmConfig).toEqual({
                provider: 'github-copilot',
                model: 'gpt-4o',
            });
            expect(result?.fallbackLlmConfig?.apiKey).toBeUndefined();
        });
    });

    describe('updateLlmConfig', () => {
        it('deve atualizar llmConfig e fallbackLlmConfig criptografados no contexto "llm" sem upsert e sem tocar mcpConfig/mcpServers', async () => {
            mockCollection.updateOne.mockResolvedValue({ matchedCount: 1 });

            const updated = await repository.updateLlmConfig(
                'ws-acme',
                { provider: 'openai', apiKey: 'sk-main-key', model: 'gpt-4o' },
                { provider: 'anthropic', apiKey: 'sk-prev-key', model: 'claude-3-5-sonnet' }
            );

            expect(updated).toBe(true);
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-main-key', 'llm');
            expect(mockEncryptionService.encrypt).toHaveBeenCalledWith('sk-prev-key', 'llm');
            expect(mockCollection.updateOne).toHaveBeenCalledTimes(1);
            expect(mockCollection.updateOne.mock.calls[0]).toHaveLength(2);
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-acme' },
                {
                    $set: {
                        llmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o',
                            apiKey: 'enc:llm:sk-main-key',
                        },
                        fallbackLlmConfig: {
                            provider: 'anthropic',
                            model: 'claude-3-5-sonnet',
                            apiKey: 'enc:llm:sk-prev-key',
                        },
                    },
                }
            );
            const [, updateDoc] = mockCollection.updateOne.mock.calls[0];
            expect(updateDoc.$set).not.toHaveProperty('mcpConfig');
            expect(updateDoc.$set).not.toHaveProperty('mcpServers');
            expect(updateDoc).not.toHaveProperty('$unset');
        });

        it('deve remover fallbackLlmConfig com $unset quando fallbackLlmConfig for null', async () => {
            mockCollection.updateOne.mockResolvedValue({ matchedCount: 1 });

            const updated = await repository.updateLlmConfig(
                'ws-acme',
                { provider: 'openai', apiKey: 'sk-new-key', model: 'gpt-4o' },
                null
            );

            expect(updated).toBe(true);
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-acme' },
                {
                    $set: {
                        llmConfig: {
                            provider: 'openai',
                            model: 'gpt-4o',
                            apiKey: 'enc:llm:sk-new-key',
                        },
                    },
                    $unset: { fallbackLlmConfig: '' },
                }
            );
        });

        it('não deve incluir fallbackLlmConfig nem $unset quando parâmetro for undefined', async () => {
            mockCollection.updateOne.mockResolvedValue({ matchedCount: 1 });

            const updated = await repository.updateLlmConfig(
                'ws-acme',
                { provider: 'google', apiKey: 'ai-key', model: 'gemini-2.5-flash' }
            );

            expect(updated).toBe(true);
            expect(mockCollection.updateOne).toHaveBeenCalledWith(
                { workspaceId: 'ws-acme' },
                {
                    $set: {
                        llmConfig: {
                            provider: 'google',
                            model: 'gemini-2.5-flash',
                            apiKey: 'enc:llm:ai-key',
                        },
                    },
                }
            );
            const [, updateDoc] = mockCollection.updateOne.mock.calls[0];
            expect(updateDoc.$set).not.toHaveProperty('fallbackLlmConfig');
            expect(updateDoc).not.toHaveProperty('$unset');
        });

        it('deve retornar false quando matchedCount for 0', async () => {
            mockCollection.updateOne.mockResolvedValue({ matchedCount: 0 });

            const updated = await repository.updateLlmConfig(
                'ws-missing',
                { provider: 'google', apiKey: 'ai-key', model: 'gemini-2.5-flash' }
            );

            expect(updated).toBe(false);
        });
    });
});
