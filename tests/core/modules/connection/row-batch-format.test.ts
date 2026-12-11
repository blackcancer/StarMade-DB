import { strict as assert } from 'node:assert';
import { createRowBatchReader } from '../../../../src/core/modules/connection/JDBCRowBatch.js';

describe('JDBC block projection compatibility', () => {
    it('falls back for duplicate, missing, empty and unsupported metadata', () => {
        const column = (label: string, name: string) => ({label, type: {name}});
        for (const columns of [
            [], [column('A', 'String'), column('a', 'Int')],
            [column('', 'String')], [column('A', 'vendor-specific')]
        ]) assert.equal(createRowBatchReader(columns), undefined);
    });
});
