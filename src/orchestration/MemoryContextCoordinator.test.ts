import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryContextCoordinator } from './MemoryContextCoordinator.js';
import { ContextAssembler } from '../harness/ContextAssembler.js';
import { TiktokenAdapter } from '../infrastructure/tokenizer/TiktokenAdapter.js';
import { ChatContext } from '../domain/ChatContext.js';
import { Message } from '../domain/Message.js';
import type { Memory } from '../domain/Memory.js';
import type { IShortTermMemory } from '../domain/ports/IShortTermMemory.js';
import type { IMemoryRepository } from '../domain/ports/IMemoryRepository.js';
import type { IQueueService } from '../domain/ports/IQueueService.js';
import type { IEmbeddingProvider } from '../domain/ports/IEmbeddingProvider.js';
import type { IMemoryReranker } from '../domain/ports/IMemoryReranker.js';

describe('MemoryContextCoordinator', () => {
    const tokenCounter = new TiktokenAdapter();
    let contextAssembler: ContextAssembler;

    const makeMemory = (id: string, content: string): Memory => ({
        id,
        tenantId: 'tenant-1',
        workspaceId: 'ws-1',
        type: 'fact',
        status: 'active',
        content,
        importance: 0.9,
        createdAt: new Date(),
        updatedAt: new Date(),
    });

    const makeMocks = () => {
        const shortTermMemory: IShortTermMemory = {
            get: vi.fn().mockResolvedValue(null),
            set: vi.fn().mockResolvedValue(undefined),
            clear: vi.fn().mockResolvedValue(undefined),
        };

        const memoryRepository: IMemoryRepository = {
            save: vi.fn().mockResolvedValue(undefined),
            saveBatch: vi.fn().mockResolvedValue(undefined),
            searchRelevant: vi.fn().mockResolvedValue([]),
            searchHybrid: vi.fn().mockResolvedValue([]),
            findByTenantId: vi.fn().mockResolvedValue([]),
            findByWorkspaceId: vi.fn().mockResolvedValue([]),
            findById: vi.fn().mockResolvedValue(null),
            delete: vi.fn().mockResolvedValue(true),
            find: vi.fn().mockResolvedValue({ total: 0, memories: [] }),
            update: vi.fn().mockResolvedValue(null),
            updateStatus: vi.fn().mockResolvedValue(true),
            findCandidates: vi.fn().mockResolvedValue([]),
            findExpired: vi.fn().mockResolvedValue([]),
            purgeExpired: vi.fn().mockResolvedValue(0),
        };

        const queueService: IQueueService = {
            dispatchMessageProcessing: vi.fn().mockResolvedValue(undefined),
            dispatchMemoryPromotion: vi.fn().mockResolvedValue(undefined),
            dispatchEvaluation: vi.fn().mockResolvedValue(undefined),
        };

        const embeddingProvider: IEmbeddingProvider = {
            generateEmbedding: vi.fn().mockResolvedValue([0.1, 0.2, 0.3]),
            generateEmbeddings: vi.fn().mockResolvedValue([[0.1, 0.2, 0.3]]),
        };

        const memoryReranker: IMemoryReranker = {
            rerank: vi.fn(async (results) =>
                results.map((r: any) => ({ ...r, finalScore: r.score ?? 1 }))
            ),
        };

        return { shortTermMemory, memoryRepository, queueService, embeddingProvider, memoryReranker };
    };

    beforeEach(() => {
        contextAssembler = new ContextAssembler(tokenCounter);
    });

    it('deve executar busca híbrida, rerank e montar contexto com instruções e memórias', async () => {
        const mocks = makeMocks();
        const mem = makeMemory('mem-1', 'Cliente utiliza plano Enterprise.');
        vi.mocked(mocks.memoryRepository.searchHybrid!).mockResolvedValueOnce([
            { memory: mem, score: 0.9, vectorRank: 1, textRank: 1 },
        ]);

        const coordinator = new MemoryContextCoordinator(
            contextAssembler,
            mocks.shortTermMemory,
            mocks.memoryRepository,
            mocks.queueService,
            mocks.embeddingProvider,
            mocks.memoryReranker,
            4096
        );

        const context = new ChatContext('thread-1', 'ws-1');
        context.addMessage(new Message('m1', 'user', 'Qual é o nosso plano?'));

        const result = await coordinator.prepareContext({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            userMessage: 'Qual é o nosso plano?',
            context,
            systemInstructions: 'INSTRUÇÃO SRE',
        });

        expect(mocks.embeddingProvider.generateEmbedding).toHaveBeenCalledWith('Qual é o nosso plano?');
        expect(mocks.memoryRepository.searchHybrid).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                query: 'Qual é o nosso plano?',
                vector: [0.1, 0.2, 0.3],
            })
        );
        expect(mocks.memoryReranker.rerank).toHaveBeenCalledTimes(1);
        expect(result.memoriesInjected).toBe(1);
        expect(result.contextUtilization).toBeGreaterThan(0);
        expect(result.assembledContext.messages.some(m => m.content.includes('INSTRUÇÃO SRE'))).toBe(true);
        expect(result.assembledContext.messages.some(m => m.content.includes('Cliente utiliza plano Enterprise.'))).toBe(true);
    });

    it('deve usar searchRelevant como fallback quando searchHybrid não estiver disponível e continuar sem embedding se falhar', async () => {
        const mocks = makeMocks();
        (mocks.memoryRepository as any).searchHybrid = undefined;
        vi.mocked(mocks.embeddingProvider.generateEmbedding).mockRejectedValueOnce(new Error('OpenAI offline'));
        vi.mocked(mocks.memoryRepository.searchRelevant).mockResolvedValueOnce([
            makeMemory('mem-fb', 'Fallback textual funcionando.'),
        ]);

        const coordinator = new MemoryContextCoordinator(
            contextAssembler,
            undefined,
            mocks.memoryRepository,
            undefined,
            mocks.embeddingProvider
        );

        const context = new ChatContext('thread-fb', 'ws-1');
        const result = await coordinator.prepareContext({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            userMessage: 'Teste fallback',
            context,
        });

        expect(mocks.memoryRepository.searchRelevant).toHaveBeenCalledWith(
            expect.objectContaining({
                tenantId: 'tenant-1',
                workspaceId: 'ws-1',
                query: 'Teste fallback',
                vector: undefined,
            })
        );
        expect(result.memoriesInjected).toBe(1);
    });

    it('deve persistir short-term memory e despachar promoção assíncrona apenas quando status for completed', async () => {
        const mocks = makeMocks();
        const coordinator = new MemoryContextCoordinator(
            contextAssembler,
            mocks.shortTermMemory,
            mocks.memoryRepository,
            mocks.queueService
        );

        const context = new ChatContext('thread-save', 'ws-1');
        context.addMessage(new Message('u1', 'user', 'Olá'));

        await coordinator.persistTurnMemory({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-save',
            assembledContext: context,
            finalResponseText: 'Resposta concluída.',
            status: 'completed',
        });

        expect(mocks.shortTermMemory.set).toHaveBeenCalledWith(
            'ws-1',
            'thread-save',
            expect.arrayContaining([
                expect.objectContaining({ role: 'user', content: 'Olá' }),
                expect.objectContaining({ role: 'assistant', content: 'Resposta concluída.' }),
            ])
        );
        expect(mocks.queueService.dispatchMemoryPromotion).toHaveBeenCalledWith(
            'tenant-1',
            'ws-1',
            'thread-save',
            expect.arrayContaining([
                expect.objectContaining({ role: 'assistant', content: 'Resposta concluída.' }),
            ])
        );

        vi.clearAllMocks();

        await coordinator.persistTurnMemory({
            tenantId: 'tenant-1',
            workspaceId: 'ws-1',
            threadId: 'thread-save',
            assembledContext: context,
            finalResponseText: 'Parcial por max_iterations.',
            status: 'max_iterations',
        });

        expect(mocks.shortTermMemory.set).toHaveBeenCalledTimes(1);
        expect(mocks.queueService.dispatchMemoryPromotion).not.toHaveBeenCalled();
    });
});
