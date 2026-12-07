import type { Collection } from 'mongodb';
import { MongoConnection } from '../infrastructure/database/MongoConnection.js';
import { CopilotAuth } from '../domain/CopilotAuth.js';
import type { ICopilotAuthRepository } from '../domain/ports/ICopilotAuthRepository.js';
import type { IEncryptionService } from '../domain/ports/IEncryptionService.js';
import { AESEncryptionService } from '../infrastructure/security/AESEncryptionService.js';

export interface CopilotAuthDocument {
    _id?: unknown;
    workspaceId: string;
    userId?: string;
    githubAccessToken: string; // encrypted
    githubLogin?: string;
    createdAt: Date;
    updatedAt: Date;
}

export class CopilotAuthRepository implements ICopilotAuthRepository {
    private static readonly ENCRYPTION_CONTEXT = 'copilot';
    private readonly encryptionService: IEncryptionService;

    constructor(encryptionService?: IEncryptionService) {
        this.encryptionService = encryptionService ?? new AESEncryptionService();
    }

    private get collection(): Collection<CopilotAuthDocument> {
        return MongoConnection.getDb().collection<CopilotAuthDocument>('copilot_auths');
    }

    async save(auth: CopilotAuth): Promise<void> {
        const now = new Date();
        const encryptedToken = this.encryptionService.encrypt(
            auth.githubAccessToken,
            CopilotAuthRepository.ENCRYPTION_CONTEXT
        );

        await this.collection.updateOne(
            { workspaceId: auth.workspaceId },
            {
                $set: {
                    workspaceId: auth.workspaceId,
                    userId: auth.userId,
                    githubAccessToken: encryptedToken,
                    githubLogin: auth.githubLogin,
                    updatedAt: now,
                },
                $setOnInsert: {
                    createdAt: auth.createdAt ?? now,
                },
            },
            { upsert: true }
        );
    }

    async findByWorkspaceId(workspaceId: string): Promise<CopilotAuth | null> {
        const doc = await this.collection.findOne({ workspaceId });
        if (!doc) return null;

        return this.toDomain(doc);
    }

    async deleteByWorkspaceId(workspaceId: string): Promise<void> {
        await this.collection.deleteOne({ workspaceId });
    }

    async ensureIndexes(): Promise<void> {
        await this.collection.createIndex({ workspaceId: 1 }, { unique: true });
    }

    private toDomain(doc: CopilotAuthDocument): CopilotAuth {
        const decryptedToken = this.encryptionService.decrypt(
            doc.githubAccessToken,
            CopilotAuthRepository.ENCRYPTION_CONTEXT
        );

        return new CopilotAuth({
            workspaceId: doc.workspaceId,
            userId: doc.userId,
            githubAccessToken: decryptedToken,
            githubLogin: doc.githubLogin,
            createdAt: doc.createdAt,
            updatedAt: doc.updatedAt,
        });
    }
}
