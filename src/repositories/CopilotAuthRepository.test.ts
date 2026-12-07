import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CopilotAuthRepository } from './CopilotAuthRepository.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import { AESEncryptionService } from '../infrastructure/security/AESEncryptionService.js';
import { MongoConnection } from '../infrastructure/database/MongoConnection.js';

const TEST_ENCRYPTION_KEY = '12345678901234567890123456789012';

describe('CopilotAuthRepository', () => {
    let repository: CopilotAuthRepository;
    let encryptionService: AESEncryptionService;
    let mockCollection: any;

    beforeEach(() => {
        encryptionService = new AESEncryptionService(TEST_ENCRYPTION_KEY);

        mockCollection = {
            findOne: vi.fn(),
            updateOne: vi.fn(),
            deleteOne: vi.fn(),
            createIndex: vi.fn(),
        };

        vi.spyOn(MongoConnection, 'getDb').mockReturnValue({
            collection: vi.fn(() => mockCollection),
        } as any);

        repository = new CopilotAuthRepository(encryptionService);
    });

    it('deve criptografar o githubAccessToken com contexto "copilot" e fazer upsert por workspaceId ao salvar', async () => {
        const createdAt = new Date('2026-01-01T00:00:00.000Z');
        const auth = new CopilotAuth({
            workspaceId: 'ws-123',
            userId: 'user-456',
            githubAccessToken: 'gho_secret_token_abc',
            githubLogin: 'octocat',
            createdAt,
        });

        await repository.save(auth);

        expect(mockCollection.updateOne).toHaveBeenCalledTimes(1);
        const [filter, update, options] = mockCollection.updateOne.mock.calls[0];

        expect(filter).toEqual({ workspaceId: 'ws-123' });
        expect(options).toEqual({ upsert: true });
        expect(update.$setOnInsert).toEqual({ createdAt });
        expect(update.$set.workspaceId).toBe('ws-123');
        expect(update.$set.userId).toBe('user-456');
        expect(update.$set.githubLogin).toBe('octocat');
        expect(update.$set.updatedAt).toBeInstanceOf(Date);

        const storedToken: string = update.$set.githubAccessToken;
        expect(storedToken).not.toBe('gho_secret_token_abc');
        expect(storedToken.split(':')).toHaveLength(3);
        expect(encryptionService.decrypt(storedToken, 'copilot')).toBe('gho_secret_token_abc');
        expect(() => encryptionService.decrypt(storedToken)).toThrow();
    });

    it('deve descriptografar o token com contexto "copilot" e retornar CopilotAuth ao buscar por workspaceId', async () => {
        const encryptedToken = encryptionService.encrypt('gho_plain_token_xyz', 'copilot');
        const createdAt = new Date('2026-01-01T00:00:00.000Z');
        const updatedAt = new Date('2026-01-02T00:00:00.000Z');

        mockCollection.findOne.mockResolvedValue({
            workspaceId: 'ws-123',
            userId: 'user-456',
            githubAccessToken: encryptedToken,
            githubLogin: 'octocat',
            createdAt,
            updatedAt,
        });

        const result = await repository.findByWorkspaceId('ws-123');

        expect(mockCollection.findOne).toHaveBeenCalledWith({ workspaceId: 'ws-123' });
        expect(result).toBeInstanceOf(CopilotAuth);
        expect(result?.workspaceId).toBe('ws-123');
        expect(result?.userId).toBe('user-456');
        expect(result?.githubAccessToken).toBe('gho_plain_token_xyz');
        expect(result?.githubLogin).toBe('octocat');
        expect(result?.createdAt).toEqual(createdAt);
        expect(result?.updatedAt).toEqual(updatedAt);
    });

    it('deve retornar null quando não encontrar registro para o workspaceId', async () => {
        mockCollection.findOne.mockResolvedValue(null);

        const result = await repository.findByWorkspaceId('ws-inexistente');

        expect(mockCollection.findOne).toHaveBeenCalledWith({ workspaceId: 'ws-inexistente' });
        expect(result).toBeNull();
    });

    it('deve remover registro por workspaceId em deleteByWorkspaceId', async () => {
        await repository.deleteByWorkspaceId('ws-123');

        expect(mockCollection.deleteOne).toHaveBeenCalledWith({ workspaceId: 'ws-123' });
    });

    it('deve criar índice único em workspaceId ao chamar ensureIndexes', async () => {
        await repository.ensureIndexes();

        expect(mockCollection.createIndex).toHaveBeenCalledWith(
            { workspaceId: 1 },
            { unique: true }
        );
    });
});
