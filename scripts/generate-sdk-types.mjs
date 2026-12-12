/** Generate the SDK column types from the compiled model registry. */
import { writeFileSync } from 'node:fs';
import { ModelClasses } from '../dist/tables/index.js';

const types = {
    BIGINT: 'string', INTEGER: 'number', VARCHAR: 'string', TEXT: 'string',
    BOOLEAN: 'boolean', TIMESTAMP: 'string', DECIMAL: 'number', DOUBLE: 'number', BLOB: 'Int8Array'
};
const rows = Object.entries(ModelClasses).map(([table, model]) => {
    const columns = model.getSchema().columns.map(column =>
        `        /** ${column.name} as returned by the typed projection. */\n        ${column.name}: ${types[column.type]}${column.nullable === false || column.primaryKey ? '' : ' | null'};`);
    return `    /** Projected values in ${table}. */\n    ${table}: {\n${columns.join('\n')}\n    };`;
});
const keys = Object.entries(ModelClasses).map(([table, model]) =>
    `    /** Complete primary key for ${table}. */\n    ${table}: Pick<TableRows['${table}'], ${model.getSchema().primaryKey.map(key=>JSON.stringify(key)).join(' | ')}>;`);
writeFileSync(new URL('../src/sdk/TableRows.d.ts', import.meta.url),
    `/** @fileoverview Generated row contracts. Run node scripts/generate-sdk-types.mjs after building. */\n/** Row projection types indexed by table and column name. */\nexport interface TableRows {\n${rows.join('\n')}\n}\n/** Primary keys indexed by SDK table name. */\nexport interface TableKeys {\n${keys.join('\n')}\n}\n`);
