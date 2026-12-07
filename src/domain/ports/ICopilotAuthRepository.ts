import type { CopilotAuth } from '../CopilotAuth.js';

export interface ICopilotAuthRepository {
    save(auth: CopilotAuth): Promise<void>;
    findByWorkspaceId(workspaceId: string): Promise<CopilotAuth | null>;
    deleteByWorkspaceId(workspaceId: string): Promise<void>;
    ensureIndexes(): Promise<void>;
}
