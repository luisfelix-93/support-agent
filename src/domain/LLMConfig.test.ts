import { describe, it, expect } from 'vitest';
import { VALID_LLM_PROVIDERS, isValidLLMProvider } from './LLMConfig.js';

describe('LLMConfig', () => {
    describe('VALID_LLM_PROVIDERS', () => {
        it('deve conter todos os provedores suportados', () => {
            expect(VALID_LLM_PROVIDERS).toEqual([
                'openai',
                'anthropic',
                'google',
                'deepseek',
                'github-copilot',
            ]);
        });
    });

    describe('isValidLLMProvider', () => {
        it.each(VALID_LLM_PROVIDERS)('deve retornar true para provedor válido: %s', (provider) => {
            expect(isValidLLMProvider(provider)).toBe(true);
        });

        it.each(['', 'azure', 'OPENAI', 'Anthropic', ' openai', 'openai '])(
            'deve retornar false para string inválida: %j',
            (value) => {
                expect(isValidLLMProvider(value)).toBe(false);
            }
        );

        it.each([null, undefined, 123, {}, [], true, false])(
            'deve retornar false para tipo não-string: %j',
            (value) => {
                expect(isValidLLMProvider(value)).toBe(false);
            }
        );
    });
});
