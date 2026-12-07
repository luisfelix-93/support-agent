import type { ICopilotTokenProvider } from './CopilotTokenService.js';

const COPILOT_MODELS_TIMEOUT_MS = 15_000;

export type CopilotModelSummary = {
    id: string;
    name: string;
    vendor?: string;
    modelPickerEnabled?: boolean;
    capabilities?: Record<string, unknown>;
};

export class CopilotUpstreamError extends Error {
    constructor(
        message: string,
        public readonly status = 502
    ) {
        super(message);
        this.name = 'CopilotUpstreamError';
    }
}

interface RawCopilotModel {
    id?: unknown;
    name?: unknown;
    vendor?: unknown;
    model_picker_enabled?: unknown;
    modelPickerEnabled?: unknown;
    capabilities?: unknown;
}

interface RawCopilotModelsResponse {
    data?: unknown;
    models?: unknown;
}

export class CopilotModelCatalogService {
    constructor(private readonly tokenService: ICopilotTokenProvider) {}

    async listModels(workspaceId: string): Promise<CopilotModelSummary[]> {
        const { token, apiEndpoint } = await this.tokenService.getCopilotToken(workspaceId);
        const url = `${apiEndpoint.replace(/\/$/, '')}/models`;

        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json',
                'Copilot-Integration-Id': 'vscode-chat',
                'Editor-Version': 'vscode/1.96.0',
                'Editor-Plugin-Version': 'copilot-chat/0.24.0',
            },
            signal: AbortSignal.timeout(COPILOT_MODELS_TIMEOUT_MS),
        });

        if (!response.ok) {
            throw new CopilotUpstreamError(
                `GitHub Copilot models request failed with HTTP ${response.status}.`,
                response.status
            );
        }

        let payload: RawCopilotModelsResponse;
        try {
            payload = (await response.json()) as RawCopilotModelsResponse;
        } catch {
            throw new CopilotUpstreamError('GitHub Copilot models endpoint returned invalid JSON response.');
        }

        const rawList = Array.isArray(payload?.data)
            ? payload.data
            : Array.isArray(payload?.models)
              ? payload.models
              : [];

        return rawList
            .filter((item): item is RawCopilotModel => Boolean(item && typeof item === 'object'))
            .filter((item) => typeof item.id === 'string' && item.id.trim().length > 0)
            .map((item) => {
                const id = (item.id as string).trim();
                const name =
                    typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : id;

                const summary: CopilotModelSummary = { id, name };
                if (typeof item.vendor === 'string' && item.vendor.trim().length > 0) {
                    summary.vendor = item.vendor.trim();
                }

                const pickerEnabled = item.model_picker_enabled ?? item.modelPickerEnabled;
                if (typeof pickerEnabled === 'boolean') {
                    summary.modelPickerEnabled = pickerEnabled;
                }

                if (item.capabilities && typeof item.capabilities === 'object' && !Array.isArray(item.capabilities)) {
                    summary.capabilities = item.capabilities as Record<string, unknown>;
                }

                return summary;
            });
    }
}
