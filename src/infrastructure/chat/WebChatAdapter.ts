import crypto from 'crypto';
import type { IChatProvider } from '../../domain/ports/IChatProvider.js';
import type { IChatRepository } from '../../domain/ports/IChatRepository.js';
import { Message } from '../../domain/Message.js';
import { logger } from '../../config/logger.js';

const log = logger.child({ module: 'WebChatAdapter' });

/**
 * Adaptador de saída para threads do Web Chat.
 *
 * Persiste respostas no ChatRepository quando ainda não constam como última mensagem
 * do assistente (ex.: fallbacks de erro, guards ou timeouts), viabilizando o polling web.
 */
export class WebChatAdapter implements IChatProvider {
    constructor(
        private readonly workspaceId: string,
        private readonly chatRepository?: IChatRepository
    ) {}

    async sendMessage(threadId: string, content: string): Promise<void> {
        if (!this.chatRepository) {
            log.debug(
                { workspaceId: this.workspaceId, threadId },
                'WebChatAdapter acionado sem chatRepository configurado; ignorando envio.'
            );
            return;
        }

        const context = await this.chatRepository.findById(threadId, this.workspaceId);
        const lastMessage = context.messages[context.messages.length - 1];

        if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content === content) {
            log.debug(
                { workspaceId: this.workspaceId, threadId },
                'Mensagem já persistida como última resposta do assistente; ignorando duplicata.'
            );
            return;
        }

        context.addMessage(new Message(crypto.randomUUID(), 'assistant', content));
        await this.chatRepository.save(context);
        log.info(
            { workspaceId: this.workspaceId, threadId },
            'Mensagem do assistente persistida para polling do Web Chat.'
        );
    }
}
