import { describe, it, expect, vi } from 'vitest';
import { WebChatAdapter } from './WebChatAdapter.js';
import { ChatContext } from '../../domain/ChatContext.js';
import { Message } from '../../domain/Message.js';
import type { IChatRepository } from '../../domain/ports/IChatRepository.js';

describe('WebChatAdapter', () => {
    it('deve persistir mensagem do assistente quando a thread estiver vazia', async () => {
        const context = new ChatContext('thread-1', 'ws-1', []);
        const chatRepository: IChatRepository = {
            findById: vi.fn().mockResolvedValue(context),
            save: vi.fn().mockResolvedValue(undefined),
        };

        const adapter = new WebChatAdapter('ws-1', chatRepository);
        await adapter.sendMessage('thread-1', 'Mensagem de fallback por timeout');

        expect(chatRepository.findById).toHaveBeenCalledWith('thread-1', 'ws-1');
        expect(context.messages).toHaveLength(1);
        expect(context.messages[0].role).toBe('assistant');
        expect(context.messages[0].content).toBe('Mensagem de fallback por timeout');
        expect(context.messages[0].id).toBeTruthy();
        expect(chatRepository.save).toHaveBeenCalledWith(context);
    });

    it('não deve duplicar nem chamar save quando a última mensagem já for do assistente com o mesmo conteúdo', async () => {
        const existingReply = new Message('msg-1', 'assistant', 'Resposta já processada');
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('msg-0', 'user', 'Oi'),
            existingReply,
        ]);
        const chatRepository: IChatRepository = {
            findById: vi.fn().mockResolvedValue(context),
            save: vi.fn().mockResolvedValue(undefined),
        };

        const adapter = new WebChatAdapter('ws-1', chatRepository);
        await adapter.sendMessage('thread-1', 'Resposta já processada');

        expect(chatRepository.findById).toHaveBeenCalledWith('thread-1', 'ws-1');
        expect(context.messages).toHaveLength(2);
        expect(chatRepository.save).not.toHaveBeenCalled();
    });

    it('deve adicionar e salvar quando a última mensagem for do usuário', async () => {
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('msg-0', 'user', 'Preciso de ajuda'),
        ]);
        const chatRepository: IChatRepository = {
            findById: vi.fn().mockResolvedValue(context),
            save: vi.fn().mockResolvedValue(undefined),
        };

        const adapter = new WebChatAdapter('ws-1', chatRepository);
        await adapter.sendMessage('thread-1', 'Ocorreu um erro interno.');

        expect(context.messages).toHaveLength(2);
        expect(context.messages[1].role).toBe('assistant');
        expect(context.messages[1].content).toBe('Ocorreu um erro interno.');
        expect(chatRepository.save).toHaveBeenCalledOnce();
        expect(chatRepository.save).toHaveBeenCalledWith(context);
    });

    it('deve adicionar e salvar quando a última mensagem for do assistente com conteúdo diferente', async () => {
        const context = new ChatContext('thread-1', 'ws-1', [
            new Message('msg-0', 'user', 'Oi'),
            new Message('msg-1', 'assistant', 'Primeira resposta'),
        ]);
        const chatRepository: IChatRepository = {
            findById: vi.fn().mockResolvedValue(context),
            save: vi.fn().mockResolvedValue(undefined),
        };

        const adapter = new WebChatAdapter('ws-1', chatRepository);
        await adapter.sendMessage('thread-1', 'Aviso de encerramento por inatividade');

        expect(context.messages).toHaveLength(3);
        expect(context.messages[2].role).toBe('assistant');
        expect(context.messages[2].content).toBe('Aviso de encerramento por inatividade');
        expect(chatRepository.save).toHaveBeenCalledOnce();
        expect(chatRepository.save).toHaveBeenCalledWith(context);
    });

    it('deve lidar graciosamente sem lançar erro quando chatRepository não for fornecido', async () => {
        const adapter = new WebChatAdapter('ws-1');

        await expect(adapter.sendMessage('thread-1', 'Qualquer mensagem')).resolves.toBeUndefined();
    });
});
