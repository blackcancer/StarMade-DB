import { strict as assert } from 'node:assert';
import { EntitiesController } from '../../src/tables/entities/EntitiesController.js';

/** Validate lookup semantics independently of the SQL engine's result ordering. */
describe('Grouped entity reads', () => {
    it('binds distinct keys, keeps input order and represents absent keys', async () => {
        const controller = new EntitiesController();
        const calls: unknown[][] = [];
        await controller.initialize({ getModule: (name: string) => name === 'parameterized-query' ? {
            getConfiguration: () => ({ maxParametersPerQuery: 2 }),
            execute: async (_sql: string, ids: string[]) => {
                calls.push(ids);
                return { success: true, columns: [{ name: 'ID' }], rows: ids.reverse().filter(id => id !== '3').map(id => [id]) };
            }
        } : undefined } as any);
        const rows = await controller.findByIds([2, '9007199254740993', 2n, 3]);
        assert.deepEqual(rows.map(row => row?.get('ID') ?? null), ['2', '9007199254740993', '2', null]);
        assert.notEqual(rows[0], rows[2]);
        assert.equal(calls.length, 2);
    });
});

describe('Grouped lookup validation', () => {
    it('rejects invalid keys before SQL and accepts an empty list', async () => {
        const controller = new EntitiesController();
        await assert.rejects(() => controller.findByIds([]));
        await controller.initialize({ getModule: () => undefined } as any);
        assert.deepEqual(await controller.findByIds([]), []);
        for (const id of [Number.MAX_SAFE_INTEGER + 1, 1.5, '9223372036854775808', -9223372036854775809n, '1.2', null, {}]) {
            await assert.rejects(() => controller.findByIds([id as any]), /exact integer/);
        }
        await assert.rejects(() => controller.findByIds([1]), /module not available/);
        const model = (controller as any).ModelClass;
        (controller as any).ModelClass = { getSchema: () => ({ ...model.getSchema(), primaryKey: ['A', 'B'] }) };
        await assert.rejects(() => controller.findByIds([1]), /one primary key/);
    });

    it('uses the default query size for a module with no configured parameter cap', async () => {
        const controller = new EntitiesController();
        const sizes: number[] = [];
        await controller.initialize({ getModule: (name: string) => name === 'parameterized-query' ? {
            getConfiguration: () => ({ maxParametersPerQuery: 0 }),
            execute: async (_sql: string, ids: string[]) => {
                sizes.push(ids.length);
                return { success: true, rows: [], columns: [] };
            }
        } : undefined } as any);
        const rows = await controller.findByIds(Array.from({ length: 101 }, (_, index) => index));
        assert.deepEqual(sizes, [100, 1]);
        assert.ok(rows.every(row => row === null));
    });
});
