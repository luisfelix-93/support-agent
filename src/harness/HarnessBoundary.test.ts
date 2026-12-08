import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const FORBIDDEN_DOMAIN_PATTERNS = [
    /workflows\//,
    /InvestigationEngine/,
    /PlaybookRegistry/,
    /EvidenceLedger/,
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
});
