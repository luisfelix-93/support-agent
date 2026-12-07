export interface CopilotAuthProps {
    workspaceId: string;
    userId?: string;
    githubAccessToken: string;
    githubLogin?: string;
    createdAt?: Date;
    updatedAt?: Date;
}

export class CopilotAuth {
    public readonly workspaceId: string;
    public readonly userId?: string;
    public readonly githubAccessToken: string;
    public readonly githubLogin?: string;
    public readonly createdAt: Date;
    public readonly updatedAt: Date;

    constructor(props: CopilotAuthProps) {
        if (!props.workspaceId || props.workspaceId.trim() === '') {
            throw new Error('[CopilotAuth] workspaceId é obrigatório.');
        }
        if (!props.githubAccessToken || props.githubAccessToken.trim() === '') {
            throw new Error('[CopilotAuth] githubAccessToken é obrigatório.');
        }

        const now = new Date();
        this.workspaceId = props.workspaceId;
        this.userId = props.userId;
        this.githubAccessToken = props.githubAccessToken;
        this.githubLogin = props.githubLogin;
        this.createdAt = props.createdAt ?? now;
        this.updatedAt = props.updatedAt ?? now;
    }
}
