import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    COPILOT_INTEGRATION_ID,
    COPILOT_OPENAI_INTENT,
    DEFAULT_COPILOT_EDITOR_VERSION,
    DEFAULT_COPILOT_PLUGIN_VERSION,
    buildCopilotInferenceHeaders,
    buildCopilotModelsHeaders,
    buildCopilotTokenHeaders,
    getCopilotEditorVersion,
    getCopilotPluginVersion,
    getCopilotUserAgent,
    sanitizeHeaderValue,
} from './CopilotHeaders.js';

describe('CopilotHeaders', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    describe('defaults', () => {
        it('builds token headers with default versions and derived User-Agent', () => {
            const headers = buildCopilotTokenHeaders('ghu_test_token', {});

            expect(headers).toEqual({
                Authorization: 'token ghu_test_token',
                Accept: 'application/json',
                'Editor-Version': DEFAULT_COPILOT_EDITOR_VERSION,
                'Editor-Plugin-Version': DEFAULT_COPILOT_PLUGIN_VERSION,
                'User-Agent': 'GitHubCopilotChat/0.35.0',
            });
            expect(headers['Editor-Version']).toBe('vscode/1.106.3');
            expect(headers['Editor-Plugin-Version']).toBe('copilot-chat/0.35.0');
        });

        it('builds models headers with bearer token and default Copilot metadata', () => {
            const headers = buildCopilotModelsHeaders('copilot_jwt_token', {});

            expect(headers).toEqual({
                Authorization: 'Bearer copilot_jwt_token',
                Accept: 'application/json',
                'Copilot-Integration-Id': COPILOT_INTEGRATION_ID,
                'Editor-Version': 'vscode/1.106.3',
                'Editor-Plugin-Version': 'copilot-chat/0.35.0',
            });
        });

        it('builds inference headers with default X-Initiator set to user', () => {
            const headers = buildCopilotInferenceHeaders(undefined, {});

            expect(headers).toEqual({
                'Copilot-Integration-Id': COPILOT_INTEGRATION_ID,
                'Editor-Version': 'vscode/1.106.3',
                'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                'Openai-Intent': COPILOT_OPENAI_INTENT,
                'X-Initiator': 'user',
            });
        });

        it('builds inference headers with explicit X-Initiator set to agent', () => {
            const headers = buildCopilotInferenceHeaders({ initiator: 'agent' }, {});

            expect(headers).toEqual({
                'Copilot-Integration-Id': COPILOT_INTEGRATION_ID,
                'Editor-Version': 'vscode/1.106.3',
                'Editor-Plugin-Version': 'copilot-chat/0.35.0',
                'Openai-Intent': COPILOT_OPENAI_INTENT,
                'X-Initiator': 'agent',
            });
        });
    });

    describe('environment variable overrides', () => {
        it('uses GITHUB_COPILOT_EDITOR_VERSION and GITHUB_COPILOT_PLUGIN_VERSION overrides across builders', () => {
            const env: NodeJS.ProcessEnv = {
                GITHUB_COPILOT_EDITOR_VERSION: '  vscode/1.108.0  ',
                GITHUB_COPILOT_PLUGIN_VERSION: '  copilot-chat/0.38.2  ',
            };

            expect(getCopilotEditorVersion(env)).toBe('vscode/1.108.0');
            expect(getCopilotPluginVersion(env)).toBe('copilot-chat/0.38.2');
            expect(getCopilotUserAgent(env)).toBe('GitHubCopilotChat/0.38.2');

            expect(buildCopilotTokenHeaders('ghu_123', env)).toMatchObject({
                'Editor-Version': 'vscode/1.108.0',
                'Editor-Plugin-Version': 'copilot-chat/0.38.2',
                'User-Agent': 'GitHubCopilotChat/0.38.2',
            });

            expect(buildCopilotModelsHeaders('tok_123', env)).toMatchObject({
                'Editor-Version': 'vscode/1.108.0',
                'Editor-Plugin-Version': 'copilot-chat/0.38.2',
            });

            expect(buildCopilotInferenceHeaders({ initiator: 'user' }, env)).toMatchObject({
                'Editor-Version': 'vscode/1.108.0',
                'Editor-Plugin-Version': 'copilot-chat/0.38.2',
            });
        });

        it('reads overrides from process.env when no custom env is provided', () => {
            vi.stubEnv('GITHUB_COPILOT_EDITOR_VERSION', 'vscode/1.109.1');
            vi.stubEnv('GITHUB_COPILOT_PLUGIN_VERSION', 'copilot-chat/0.39.0');

            expect(buildCopilotTokenHeaders('ghu_env')).toMatchObject({
                'Editor-Version': 'vscode/1.109.1',
                'Editor-Plugin-Version': 'copilot-chat/0.39.0',
                'User-Agent': 'GitHubCopilotChat/0.39.0',
            });
        });

        it('falls back to default plugin version suffix in User-Agent when plugin version lacks a version part', () => {
            expect(getCopilotUserAgent({ GITHUB_COPILOT_PLUGIN_VERSION: 'copilot-chat' })).toBe(
                'GitHubCopilotChat/0.35.0'
            );
            expect(getCopilotUserAgent({ GITHUB_COPILOT_PLUGIN_VERSION: 'copilot-chat/' })).toBe(
                'GitHubCopilotChat/0.35.0'
            );
        });
    });

    describe('header injection sanitization', () => {
        it.each<{ label: string; raw: string | undefined }>([
            { label: 'undefined', raw: undefined },
            { label: 'empty string', raw: '' },
            { label: 'whitespace-only', raw: '   \t  ' },
            { label: 'CRLF injection', raw: 'vscode/1.106.3\r\nX-Injected: evil' },
            { label: 'LF injection', raw: 'vscode/1.106.3\nX-Injected: evil' },
            { label: 'CR injection', raw: 'vscode/1.106.3\rX-Injected: evil' },
            { label: 'NUL byte', raw: 'vscode/1.106.3\u0000' },
            { label: 'DEL control char', raw: 'vscode/1.106.3\u007F' },
            { label: 'ESC control char', raw: 'vscode/1.106.3\u001B[31m' },
        ])('falls back to default when env value has $label', ({ raw }) => {
            const env: NodeJS.ProcessEnv = {
                GITHUB_COPILOT_EDITOR_VERSION: raw,
                GITHUB_COPILOT_PLUGIN_VERSION: raw,
            };

            expect(sanitizeHeaderValue(raw, 'fallback-value')).toBe('fallback-value');
            expect(getCopilotEditorVersion(env)).toBe(DEFAULT_COPILOT_EDITOR_VERSION);
            expect(getCopilotPluginVersion(env)).toBe(DEFAULT_COPILOT_PLUGIN_VERSION);
            expect(getCopilotUserAgent(env)).toBe('GitHubCopilotChat/0.35.0');
            expect(buildCopilotModelsHeaders('tok', env)).toMatchObject({
                'Editor-Version': DEFAULT_COPILOT_EDITOR_VERSION,
                'Editor-Plugin-Version': DEFAULT_COPILOT_PLUGIN_VERSION,
            });
            expect(buildCopilotInferenceHeaders(undefined, env)).toMatchObject({
                'Editor-Version': DEFAULT_COPILOT_EDITOR_VERSION,
                'Editor-Plugin-Version': DEFAULT_COPILOT_PLUGIN_VERSION,
            });
        });
    });
});
