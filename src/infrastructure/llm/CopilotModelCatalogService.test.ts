import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    CopilotModelCatalogService,
    CopilotUpstreamError,
    isEligibleCopilotModel,
    type CopilotModelCacheClient,
    type CopilotModelSummary,
} from './CopilotModelCatalogService.js';
import {
    CopilotNotConnectedError,
    type ICopilotTokenProvider,
} from './CopilotTokenService.js';

function makeEligibleModel(overrides: Partial<CopilotModelSummary> = {}): CopilotModelSummary {
    return {
        id: 'gpt-4o',
        name: 'GPT-4o',
        vendor: 'openai',
        modelPickerEnabled: true,
        capabilities: {
            type: 'chat',
            supports: { tool_calls: true },
        },
        ...overrides,
    };
}

function createRedisMock(): CopilotModelCacheClient {
    return {
        get: vi.fn().mockResolvedValue(null),
        set: vi.fn().mockResolvedValue('OK'),
        del: vi.fn().mockResolvedValue(1),
    };
}

describe('isEligibleCopilotModel', () => {
    it('deve retornar true quando capabilities.type === "chat" e capabilities.supports.tool_calls === true', () => {
        expect(isEligibleCopilotModel(makeEligibleModel())).toBe(true);
        expect(
            isEligibleCopilotModel({
                id: 'claude-3.5-sonnet',
                name: 'Claude 3.5 Sonnet',
                modelPickerEnabled: true,
                capabilities: {
                    type: 'chat',
                    family: 'claude',
                    supports: { tool_calls: true, streaming: true },
                },
            })
        ).toBe(true);
    });

    it.each<{ label: string; capabilities: unknown }>([
        { label: 'capabilities ausente', capabilities: undefined },
        { label: 'capabilities nulo', capabilities: null },
        { label: 'capabilities como array', capabilities: [] },
        { label: 'type igual a "embeddings"', capabilities: { type: 'embeddings', supports: { tool_calls: true } } },
        { label: 'type igual a "completion"', capabilities: { type: 'completion', supports: { tool_calls: true } } },
        { label: 'type ausente', capabilities: { supports: { tool_calls: true } } },
        { label: 'supports ausente', capabilities: { type: 'chat' } },
        { label: 'supports nulo', capabilities: { type: 'chat', supports: null } },
        { label: 'supports como array', capabilities: { type: 'chat', supports: [] } },
        { label: 'tool_calls false', capabilities: { type: 'chat', supports: { tool_calls: false } } },
        { label: 'tool_calls ausente', capabilities: { type: 'chat', supports: {} } },
        { label: 'tool_calls string "true"', capabilities: { type: 'chat', supports: { tool_calls: 'true' } } },
        { label: 'tool_calls numérico 1', capabilities: { type: 'chat', supports: { tool_calls: 1 } } },
    ])('deve retornar false quando $label', ({ capabilities }) => {
        const model = {
            id: 'test-model',
            name: 'Test Model',
            modelPickerEnabled: true,
            capabilities: capabilities as Record<string, unknown>,
        };

        expect(isEligibleCopilotModel(model)).toBe(false);
    });

    it.each<{ label: string; overrides: Partial<CopilotModelSummary>; expected: boolean }>([
        { label: 'modelPickerEnabled é false', overrides: { modelPickerEnabled: false }, expected: false },
        { label: 'modelPickerEnabled é undefined', overrides: { modelPickerEnabled: undefined }, expected: false },
        { label: 'policyState é "enabled"', overrides: { policyState: 'enabled' }, expected: true },
        { label: 'policyState é "disabled"', overrides: { policyState: 'disabled' }, expected: false },
        { label: 'policyState é "unconfigured"', overrides: { policyState: 'unconfigured' }, expected: false },
        {
            label: 'supportedEndpoints contém "/chat/completions"',
            overrides: { supportedEndpoints: ['/chat/completions'] },
            expected: true,
        },
        {
            label: 'supportedEndpoints contém "/responses"',
            overrides: { supportedEndpoints: ['/responses'] },
            expected: true,
        },
        {
            label: 'supportedEndpoints contém "chat/completions" sem barra inicial',
            overrides: { supportedEndpoints: ['chat/completions'] },
            expected: true,
        },
        {
            label: 'supportedEndpoints contém apenas "/embeddings"',
            overrides: { supportedEndpoints: ['/embeddings'] },
            expected: false,
        },
        {
            label: 'supportedEndpoints é array vazio',
            overrides: { supportedEndpoints: [] },
            expected: false,
        },
    ])('deve retornar $expected quando $label', ({ overrides, expected }) => {
        expect(isEligibleCopilotModel(makeEligibleModel(overrides))).toBe(expected);
    });
});

describe('CopilotModelCatalogService', () => {
    let tokenServiceMock: ICopilotTokenProvider;
    let redisMock: CopilotModelCacheClient;
    let catalogService: CopilotModelCatalogService;
    let catalogServiceWithRedis: CopilotModelCatalogService;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        tokenServiceMock = {
            getCopilotToken: vi.fn().mockResolvedValue({
                token: 'copilot-token-xyz',
                apiEndpoint: 'https://api.individual.githubcopilot.com/',
                expiresAt: 9999999999,
            }),
            invalidateToken: vi.fn().mockResolvedValue(undefined),
        };

        redisMock = createRedisMock();
        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        catalogService = new CopilotModelCatalogService(tokenServiceMock);
        catalogServiceWithRedis = new CopilotModelCatalogService(tokenServiceMock, redisMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    describe('listModels', () => {
        it('deve consultar /models com headers corretos, normalizar data e retornar apenas modelos elegíveis', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'claude-3.5-sonnet',
                            vendor: 'anthropic',
                            modelPickerEnabled: false,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'no-capabilities-model',
                            name: 'No Caps',
                        },
                        {
                            id: 'text-embedding-3-small',
                            name: 'Embedding',
                            capabilities: { type: 'embeddings', supports: { tool_calls: true } },
                        },
                        {
                            id: 'o1-preview',
                            name: 'o1-preview',
                            capabilities: { type: 'chat', supports: { tool_calls: false } },
                        },
                        {
                            id: '',
                            name: 'Invalid',
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const models = await catalogService.listModels('ws-1');

            expect(tokenServiceMock.getCopilotToken).toHaveBeenCalledWith('ws-1');
            expect(fetchMock).toHaveBeenCalledWith(
                'https://api.individual.githubcopilot.com/models',
                expect.objectContaining({
                    method: 'GET',
                    headers: {
                        Authorization: 'Bearer copilot-token-xyz',
                        Accept: 'application/json',
                        'Copilot-Integration-Id': 'vscode-chat',
                        'Editor-Version': 'vscode/1.106.3',
                        'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                    },
                    signal: expect.any(AbortSignal),
                })
            );

            expect(models).toEqual([makeEligibleModel()]);
        });

        it('deve aceitar payload com propriedade models quando data não existir e retornar apenas elegíveis', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    models: [
                        {
                            id: 'o3-mini',
                            name: 'o3-mini',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'text-embedding-ada-002',
                            name: 'Ada',
                            capabilities: { type: 'embeddings', supports: { tool_calls: false } },
                        },
                    ],
                }),
            });

            const models = await catalogService.listModels('ws-1');
            expect(models).toEqual([
                {
                    id: 'o3-mini',
                    name: 'o3-mini',
                    modelPickerEnabled: true,
                    capabilities: { type: 'chat', supports: { tool_calls: true } },
                },
            ]);
        });

        it('deve retornar modelos elegíveis do cache Redis em cache hit sem chamar fetch', async () => {
            const eligible = makeEligibleModel();
            const ineligibleCached: CopilotModelSummary = {
                id: 'text-embedding-3-small',
                name: 'Embedding',
                capabilities: { type: 'embeddings', supports: { tool_calls: false } },
            };

            vi.mocked(redisMock.get).mockResolvedValueOnce(
                JSON.stringify([eligible, ineligibleCached])
            );

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(tokenServiceMock.getCopilotToken).toHaveBeenCalledWith('ws-1');
            expect(redisMock.get).toHaveBeenCalledWith('copilot:models:ws-1');
            expect(fetchMock).not.toHaveBeenCalled();
            expect(redisMock.set).not.toHaveBeenCalled();
            expect(models).toEqual([eligible]);
        });

        it('deve consultar upstream, filtrar e gravar no Redis com TTL de 60s em cache miss', async () => {
            const expectedModel = makeEligibleModel();
            vi.mocked(redisMock.get).mockResolvedValueOnce(null);

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'o1-mini',
                            name: 'o1-mini',
                            capabilities: { type: 'chat', supports: { tool_calls: false } },
                        },
                    ],
                }),
            });

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(redisMock.get).toHaveBeenCalledWith('copilot:models:ws-1');
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(redisMock.set).toHaveBeenCalledWith(
                'copilot:models:ws-1',
                JSON.stringify([expectedModel]),
                'EX',
                60
            );
            expect(models).toEqual([expectedModel]);
        });

        it.each<{ label: string; cachedValue: string }>([
            { label: 'JSON inválido', cachedValue: '{not-valid-json' },
            { label: 'JSON não-array', cachedValue: JSON.stringify({ id: 'gpt-4o' }) },
            { label: 'array com item inválido', cachedValue: JSON.stringify([{ id: '', name: 'GPT-4o' }]) },
        ])('deve fazer fallback gracioso para fetch quando cache Redis contiver $label', async ({ cachedValue }) => {
            const expectedModel = makeEligibleModel();
            vi.mocked(redisMock.get).mockResolvedValueOnce(cachedValue);

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(redisMock.set).toHaveBeenCalledWith(
                'copilot:models:ws-1',
                JSON.stringify([expectedModel]),
                'EX',
                60
            );
            expect(models).toEqual([expectedModel]);
        });

        it('deve fazer fallback gracioso para fetch quando redis.get rejeitar', async () => {
            const expectedModel = makeEligibleModel();
            vi.mocked(redisMock.get).mockRejectedValueOnce(new Error('Redis read failure'));

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(models).toEqual([expectedModel]);
        });

        it('deve retornar modelos normalmente mesmo quando redis.set rejeitar', async () => {
            const expectedModel = makeEligibleModel();
            vi.mocked(redisMock.get).mockResolvedValueOnce(null);
            vi.mocked(redisMock.set).mockRejectedValueOnce(new Error('Redis write failure'));

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(redisMock.set).toHaveBeenCalledTimes(1);
            expect(models).toEqual([expectedModel]);
        });

        it('deve propagar CopilotNotConnectedError mesmo com cache Redis populado, sem chamar redis.get nem fetch', async () => {
            vi.mocked(tokenServiceMock.getCopilotToken).mockRejectedValueOnce(
                new CopilotNotConnectedError('Not connected')
            );
            vi.mocked(redisMock.get).mockResolvedValueOnce(JSON.stringify([makeEligibleModel()]));

            await expect(catalogServiceWithRedis.listModels('ws-1')).rejects.toThrow(
                CopilotNotConnectedError
            );
            expect(redisMock.get).not.toHaveBeenCalled();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('deve lançar CopilotUpstreamError quando endpoint /models retornar HTTP não-OK sem gravar no Redis', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: false,
                status: 503,
            });

            await expect(catalogServiceWithRedis.listModels('ws-1')).rejects.toThrow(
                CopilotUpstreamError
            );
            expect(redisMock.set).not.toHaveBeenCalled();
        });

        it('deve lançar CopilotUpstreamError quando endpoint /models retornar JSON inválido sem gravar no Redis', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => {
                    throw new SyntaxError('Unexpected token');
                },
            });

            await expect(catalogServiceWithRedis.listModels('ws-1')).rejects.toThrow(
                CopilotUpstreamError
            );
            expect(redisMock.set).not.toHaveBeenCalled();
        });

        it('deve rejeitar apiEndpoint não confiável com CopilotUpstreamError sem chamar fetch', async () => {
            vi.mocked(tokenServiceMock.getCopilotToken).mockResolvedValueOnce({
                token: 'copilot-token-xyz',
                apiEndpoint: 'http://169.254.169.254/latest',
                expiresAt: 9999999999,
            });

            await expect(catalogService.listModels('ws-1')).rejects.toThrow(CopilotUpstreamError);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('deve sanitizar propriedades extras e __proto__ ao ler modelos do cache Redis', async () => {
            const poisonedJson =
                '[{"id":"gpt-4o","name":"GPT-4o","modelPickerEnabled":true,"extra":"ignored","capabilities":{"type":"chat","supports":{"tool_calls":true},"__proto__":{"polluted":true}}}]';
            vi.mocked(redisMock.get).mockResolvedValueOnce(poisonedJson);

            const models = await catalogServiceWithRedis.listModels('ws-1');

            expect(models).toEqual([
                {
                    id: 'gpt-4o',
                    name: 'GPT-4o',
                    modelPickerEnabled: true,
                    capabilities: { type: 'chat', supports: { tool_calls: true } },
                },
            ]);
            expect(Object.prototype.hasOwnProperty.call(models[0], 'extra')).toBe(false);
        });

        it('deve normalizar policy.state e supported_endpoints, rejeitar kimi-k3-base e manter gpt-6.1-sol', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'kimi-k3-base',
                            name: 'Experimental',
                            vendor: 'moonshot',
                            model_picker_enabled: false,
                            policy: { state: 'enabled' },
                            supported_endpoints: ['/chat/completions'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'gpt-6.1-sol',
                            name: 'GPT-6.1 Sol',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            policy: { state: 'ENABLED' },
                            supported_endpoints: ['/responses', 'responses', '/chat/completions'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                        {
                            id: 'disabled-policy-model',
                            name: 'Disabled Policy',
                            model_picker_enabled: true,
                            policy: { state: 'disabled' },
                            supported_endpoints: ['/chat/completions'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const models = await catalogService.listModels('ws-1');

            expect(models).toEqual([
                {
                    id: 'gpt-6.1-sol',
                    name: 'GPT-6.1 Sol',
                    vendor: 'openai',
                    modelPickerEnabled: true,
                    policyState: 'enabled',
                    supportedEndpoints: ['/responses', '/chat/completions'],
                    capabilities: { type: 'chat', supports: { tool_calls: true } },
                },
            ]);
        });

        it('deve preservar policyState e supportedEndpoints no round-trip pelo cache Redis', async () => {
            const store = new Map<string, string>();
            vi.mocked(redisMock.get).mockImplementation(async (key) => store.get(key) ?? null);
            vi.mocked(redisMock.set).mockImplementation(async (key, value) => {
                store.set(key, value);
                return 'OK';
            });

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-6.1-sol',
                            name: 'GPT-6.1 Sol',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            policy: { state: 'enabled' },
                            supported_endpoints: ['/responses'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const first = await catalogServiceWithRedis.listModels('ws-1');
            const second = await catalogServiceWithRedis.listModels('ws-1');

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(second).toEqual(first);
            expect(second).toEqual([
                {
                    id: 'gpt-6.1-sol',
                    name: 'GPT-6.1 Sol',
                    vendor: 'openai',
                    modelPickerEnabled: true,
                    policyState: 'enabled',
                    supportedEndpoints: ['/responses'],
                    capabilities: { type: 'chat', supports: { tool_calls: true } },
                },
            ]);
        });
    });

    describe('getModelById', () => {
        it('deve retornar o resumo normalizado incluindo supportedEndpoints quando o modelo for encontrado', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-6.1-sol',
                            name: 'GPT-6.1 Sol',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            policy: { state: 'enabled' },
                            supported_endpoints: ['/responses'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const model = await catalogService.getModelById('ws-1', '  gpt-6.1-sol  ');

            expect(model).toEqual({
                id: 'gpt-6.1-sol',
                name: 'GPT-6.1 Sol',
                vendor: 'openai',
                modelPickerEnabled: true,
                policyState: 'enabled',
                supportedEndpoints: ['/responses'],
                capabilities: { type: 'chat', supports: { tool_calls: true } },
            });
        });

        it('deve retornar null quando o modelo não existir ou não for elegível', async () => {
            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'kimi-k3-base',
                            name: 'Experimental',
                            model_picker_enabled: false,
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const missing = await catalogService.getModelById('ws-1', 'kimi-k3-base');

            expect(missing).toBeNull();
        });

        it.each(['', '   '])('deve retornar null para modelId em branco ("%s") sem consultar upstream ou cache', async (blankId) => {
            const result = await catalogServiceWithRedis.getModelById('ws-1', blankId);

            expect(result).toBeNull();
            expect(tokenServiceMock.getCopilotToken).not.toHaveBeenCalled();
            expect(redisMock.get).not.toHaveBeenCalled();
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('deve reutilizar cache Redis entre chamadas consecutivas de getModelById', async () => {
            const store = new Map<string, string>();
            vi.mocked(redisMock.get).mockImplementation(async (key) => store.get(key) ?? null);
            vi.mocked(redisMock.set).mockImplementation(async (key, value) => {
                store.set(key, value);
                return 'OK';
            });

            fetchMock.mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => ({
                    data: [
                        {
                            id: 'gpt-4o',
                            name: 'GPT-4o',
                            vendor: 'openai',
                            model_picker_enabled: true,
                            supported_endpoints: ['/chat/completions'],
                            capabilities: { type: 'chat', supports: { tool_calls: true } },
                        },
                    ],
                }),
            });

            const first = await catalogServiceWithRedis.getModelById('ws-1', 'gpt-4o');
            const second = await catalogServiceWithRedis.getModelById('ws-1', 'gpt-4o');

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(redisMock.get).toHaveBeenCalledTimes(2);
            expect(first).toEqual(second);
            expect(second?.supportedEndpoints).toEqual(['/chat/completions']);
        });
    });

    describe('invalidateCache', () => {
        it('deve remover a chave copilot:models:{workspaceId} no Redis', async () => {
            await catalogServiceWithRedis.invalidateCache('ws-1');

            expect(redisMock.del).toHaveBeenCalledWith('copilot:models:ws-1');
        });

        it('não deve falhar quando Redis não tiver sido injetado', async () => {
            await expect(catalogService.invalidateCache('ws-1')).resolves.toBeUndefined();
        });

        it('não deve falhar quando redis.del rejeitar', async () => {
            vi.mocked(redisMock.del).mockRejectedValueOnce(new Error('Redis delete failure'));

            await expect(catalogServiceWithRedis.invalidateCache('ws-1')).resolves.toBeUndefined();
            expect(redisMock.del).toHaveBeenCalledWith('copilot:models:ws-1');
        });
    });
});
