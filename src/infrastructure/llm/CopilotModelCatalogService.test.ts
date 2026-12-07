import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    CopilotModelCatalogService,
    CopilotUpstreamError,
} from './CopilotModelCatalogService.js';
import {
    CopilotNotConnectedError,
    type ICopilotTokenProvider,
} from './CopilotTokenService.js';

describe('CopilotModelCatalogService', () => {
    let tokenServiceMock: ICopilotTokenProvider;
    let catalogService: CopilotModelCatalogService;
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

        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);

        catalogService = new CopilotModelCatalogService(tokenServiceMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('deve consultar /models com headers corretos e normalizar payload em data', async () => {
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
                        capabilities: { supports: { tool_calls: true } },
                    },
                    {
                        id: 'claude-3.5-sonnet',
                        vendor: 'anthropic',
                        modelPickerEnabled: false,
                    },
                    {
                        id: '',
                        name: 'Invalid',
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
                    'Editor-Version': 'vscode/1.96.0',
                    'Editor-Plugin-Version': 'copilot-chat/0.24.0',
                },
                signal: expect.any(AbortSignal),
            })
        );

        expect(models).toEqual([
            {
                id: 'gpt-4o',
                name: 'GPT-4o',
                vendor: 'openai',
                modelPickerEnabled: true,
                capabilities: { supports: { tool_calls: true } },
            },
            {
                id: 'claude-3.5-sonnet',
                name: 'claude-3.5-sonnet',
                vendor: 'anthropic',
                modelPickerEnabled: false,
            },
        ]);
    });

    it('deve aceitar payload com propriedade models quando data não existir', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: async () => ({
                models: [{ id: 'o3-mini', name: 'o3-mini' }],
            }),
        });

        const models = await catalogService.listModels('ws-1');
        expect(models).toEqual([{ id: 'o3-mini', name: 'o3-mini' }]);
    });

    it('deve lançar CopilotUpstreamError quando endpoint /models retornar HTTP não-OK', async () => {
        fetchMock.mockResolvedValueOnce({
            ok: false,
            status: 503,
        });

        await expect(catalogService.listModels('ws-1')).rejects.toThrow(CopilotUpstreamError);
    });

    it('deve propagar CopilotNotConnectedError quando workspace não estiver conectado', async () => {
        vi.mocked(tokenServiceMock.getCopilotToken).mockRejectedValueOnce(
            new CopilotNotConnectedError('Not connected')
        );

        await expect(catalogService.listModels('ws-1')).rejects.toThrow(CopilotNotConnectedError);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
