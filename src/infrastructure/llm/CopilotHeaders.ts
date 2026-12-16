export const DEFAULT_COPILOT_EDITOR_VERSION = 'vscode/1.106.3';
export const DEFAULT_COPILOT_PLUGIN_VERSION = 'copilot-chat/0.35.0';
export const COPILOT_INTEGRATION_ID = 'vscode-chat';
export const COPILOT_OPENAI_INTENT = 'conversation-panel';

export type CopilotInitiator = 'user' | 'agent';

const CONTROL_CHARS_REGEX = /[\u0000-\u001F\u007F]/;
const DEFAULT_PLUGIN_VERSION_NUMBER = DEFAULT_COPILOT_PLUGIN_VERSION.split('/')[1] ?? '0.35.0';

/**
 * Validates and trims a header value, falling back if empty or containing control characters.
 */
export function sanitizeHeaderValue(raw: string | undefined, fallback: string): string {
    if (typeof raw !== 'string') {
        return fallback;
    }

    const trimmed = raw.trim();
    if (trimmed.length === 0 || CONTROL_CHARS_REGEX.test(trimmed)) {
        return fallback;
    }

    return trimmed;
}

export function getCopilotEditorVersion(env: NodeJS.ProcessEnv = process.env): string {
    return sanitizeHeaderValue(env.GITHUB_COPILOT_EDITOR_VERSION, DEFAULT_COPILOT_EDITOR_VERSION);
}

export function getCopilotPluginVersion(env: NodeJS.ProcessEnv = process.env): string {
    return sanitizeHeaderValue(env.GITHUB_COPILOT_PLUGIN_VERSION, DEFAULT_COPILOT_PLUGIN_VERSION);
}

export function getCopilotUserAgent(env: NodeJS.ProcessEnv = process.env): string {
    const pluginVersion = getCopilotPluginVersion(env);
    const slashIndex = pluginVersion.indexOf('/');
    const versionPart = slashIndex !== -1 ? pluginVersion.slice(slashIndex + 1).trim() : '';

    return `GitHubCopilotChat/${versionPart.length > 0 ? versionPart : DEFAULT_PLUGIN_VERSION_NUMBER}`;
}

export function buildCopilotTokenHeaders(
    githubAccessToken: string,
    env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
    return {
        Authorization: `token ${githubAccessToken}`,
        Accept: 'application/json',
        'Editor-Version': getCopilotEditorVersion(env),
        'Editor-Plugin-Version': getCopilotPluginVersion(env),
        'User-Agent': getCopilotUserAgent(env),
    };
}

export function buildCopilotModelsHeaders(
    copilotToken: string,
    env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
    return {
        Authorization: `Bearer ${copilotToken}`,
        Accept: 'application/json',
        'Copilot-Integration-Id': COPILOT_INTEGRATION_ID,
        'Editor-Version': getCopilotEditorVersion(env),
        'Editor-Plugin-Version': getCopilotPluginVersion(env),
    };
}

export function buildCopilotInferenceHeaders(
    options?: { initiator?: CopilotInitiator },
    env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
    return {
        'Copilot-Integration-Id': COPILOT_INTEGRATION_ID,
        'Editor-Version': getCopilotEditorVersion(env),
        'Editor-Plugin-Version': getCopilotPluginVersion(env),
        'Openai-Intent': COPILOT_OPENAI_INTENT,
        'X-Initiator': options?.initiator ?? 'user',
    };
}
