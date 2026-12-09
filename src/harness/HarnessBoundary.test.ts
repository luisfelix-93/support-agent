import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const FORBIDDEN_DOMAIN_PATTERNS = [
    /workflows\//,
    /InvestigationEngine/,
    /PlaybookRegistry/,
    /EvidenceLedger/,
];

const FORBIDDEN_MEMORY_PATTERNS = [
    /IMemoryRepository/,
    /IShortTermMemory/,
    /IMemoryReranker/,
    /IEmbeddingProvider/,
    /IContextAssembler/,
    /\.\.\/domain\/Memory/,
];

const FORBIDDEN_ORCHESTRATION_INFRA_PATTERNS = [
    /ProcessAgentResponseUseCase/,
    /infrastructure\/chat\//,
    /infrastructure\/llm\//,
    /infrastructure\/mcp\//,
    /infrastructure\/database\//,
    /infrastructure\/queue\//,
];

describe('AgentHarness Architectural Boundaries', () => {
    it('arquivos de produção em src/harness/ e IAgentHarness.ts não devem importar módulos de resolução/domínio', () => {
        const harnessDir = path.resolve(process.cwd(), 'src', 'harness');
        const productionFiles = fs
            .readdirSync(harnessDir)
            .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
            .map((file) => path.join(harnessDir, file));

        const filesToCheck = [
            ...productionFiles,
            path.resolve(process.cwd(), 'src', 'domain', 'ports', 'IAgentHarness.ts'),
        ];

        expect(filesToCheck.length).toBeGreaterThan(1);

        for (const filePath of filesToCheck) {
            const content = fs.readFileSync(filePath, 'utf-8');
            for (const pattern of FORBIDDEN_DOMAIN_PATTERNS) {
                expect(
                    content,
                    `Arquivo ${path.relative(process.cwd(), filePath)} violou fronteira ao referenciar ${pattern}`
                ).not.toMatch(pattern);
            }
        }
    });

    it('AgentHarness.ts e IAgentHarness.ts não devem importar dependências de Memory 2.0', () => {
        const filesToCheck = [
            path.resolve(process.cwd(), 'src', 'harness', 'AgentHarness.ts'),
            path.resolve(process.cwd(), 'src', 'domain', 'ports', 'IAgentHarness.ts'),
        ];

        for (const filePath of filesToCheck) {
            const content = fs.readFileSync(filePath, 'utf-8');
            for (const pattern of FORBIDDEN_MEMORY_PATTERNS) {
                expect(
                    content,
                    `Arquivo ${path.relative(process.cwd(), filePath)} violou fronteira de memória ao referenciar ${pattern}`
                ).not.toMatch(pattern);
            }
        }
    });

    it('arquivos de produção em src/orchestration/ não devem depender de UseCases nem adaptadores concretos de infraestrutura', () => {
        const orchestrationDir = path.resolve(process.cwd(), 'src', 'orchestration');
        const productionFiles = fs
            .readdirSync(orchestrationDir)
            .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
            .map((file) => path.join(orchestrationDir, file));

        expect(productionFiles.length).toBeGreaterThan(0);

        for (const filePath of productionFiles) {
            const content = fs.readFileSync(filePath, 'utf-8');
            for (const pattern of FORBIDDEN_ORCHESTRATION_INFRA_PATTERNS) {
                expect(
                    content,
                    `Arquivo ${path.relative(process.cwd(), filePath)} violou fronteira ao referenciar ${pattern}`
                ).not.toMatch(pattern);
            }
        }
    });

    it('src/domain/contracts/AgentContracts.ts não deve depender de workflows/ ou infrastructure/', () => {
        const contractsFile = path.resolve(process.cwd(), 'src', 'domain', 'contracts', 'AgentContracts.ts');
        const content = fs.readFileSync(contractsFile, 'utf-8');

        expect(content).not.toMatch(/workflows\//);
        expect(content).not.toMatch(/infrastructure\//);
    });
});
