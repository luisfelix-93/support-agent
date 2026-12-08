import { describe, it, expect } from 'vitest';
import {
    InfrastructureToolDeduplicationStrategy,
    getInfrastructureToolTargetKey
} from './InfrastructureToolDeduplicationStrategy.js';

describe('InfrastructureToolDeduplicationStrategy', () => {
    const strategy = new InfrastructureToolDeduplicationStrategy();

    it('deve extrair identificador canônico de recurso e ignorar parâmetros cosméticos', () => {
        const key1 = strategy.getTargetKey({
            name: 'discover_postgres_schema',
            parameters: { table_name: 'attendances', output_format: 'json' }
        });
        const key2 = strategy.getTargetKey({
            name: 'discover_postgres_schema',
            parameters: { table_name: 'attendances', schema_name: 'public', output_format: 'markdown' }
        });
        const key3 = getInfrastructureToolTargetKey({
            name: 'discover_postgres_schema',
            parameters: { table_name: '  ATTENDANCES  ' }
        });

        expect(key1).toBe('discover_postgres_schema:table_name=attendances');
        expect(key2).toBe('discover_postgres_schema:table_name=attendances');
        expect(key3).toBe('discover_postgres_schema:table_name=attendances');

        const keyOther = strategy.getTargetKey({
            name: 'discover_postgres_schema',
            parameters: { table_name: 'users' }
        });
        expect(keyOther).toBe('discover_postgres_schema:table_name=users');
    });

    it('deve reconhecer alvos em queries e ferramentas sem parâmetros', () => {
        const qKey1 = strategy.getTargetKey({
            name: 'query_postgres',
            parameters: { query: 'SELECT count(*) FROM attendances', output_format: 'json' }
        });
        const qKey2 = strategy.getTargetKey({
            name: 'query_postgres',
            parameters: { query: 'SELECT count(*) FROM attendances', output_format: 'markdown' }
        });
        const qKey3 = strategy.getTargetKey({
            name: 'query_postgres',
            parameters: { query: 'SELECT\n  count(*)\n  FROM   attendances  ', output_format: 'json' }
        });

        expect(qKey1).toBe(qKey2);
        expect(qKey3).toBe(qKey1);

        const emptyKey1 = strategy.getTargetKey({ name: 'list_my_integrations', parameters: {} });
        const emptyKey2 = strategy.getTargetKey({ name: 'list_my_integrations' });
        expect(emptyKey1).toBe('list_my_integrations');
        expect(emptyKey2).toBe('list_my_integrations');
    });
});
