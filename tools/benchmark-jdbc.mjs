/** Benchmark the selected built checkout on a disposable HSQLDB fixture. */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { decoderProvenance } from '../scripts/decoder-provenance.mjs';
const root = resolve(process.argv[2] ?? '.');
decoderProvenance(root);
const { HSQLManager, QueryExecutor } = await import(pathToFileURL(join(root, 'dist/core/index.js')));
const { EntitiesController } = await import(pathToFileURL(join(root, 'dist/tables/entities/EntitiesController.js')));
const scratch = mkdtempSync('/tmp/starmade-db-compare.');
let manager;
async function measure(operation, count, fn, check = () => {}) {
    const times = [];
    for (let i = -2; i < count; i++) {
        const start = performance.now();
        const value = await fn(i);
        const ms = performance.now() - start;
        check(value);
        if (i >= 0) times.push(ms);
    }
    const samplesMs = times.slice();
    times.sort((a,b) => a-b);
    console.log(JSON.stringify({ operation, count, samplesMs, p50: (times[Math.floor((count - 1) / 2)] + times[Math.ceil((count - 1) / 2)]) / 2,
        p95: times[Math.ceil(count * .95) - 1] }));
}
try {
    cpSync(join(root, 'tests/sandbox'), scratch, { recursive: true, filter: path => !path.endsWith('/.log') });
    const start = performance.now();
    manager = new HSQLManager({ starmadeDir: scratch, worldName: 'test_world', connection: { readOnly: false },
        logging: { level: 'error', enableConsole: false, enableFile: false } });
    await manager.initialize();
    const queries = new QueryExecutor();
    await queries.initialize(manager);
    manager.registerModule(queries);
    console.log(JSON.stringify({ operation: 'startup', p50: performance.now() - start }));
    const parameterized = manager.getModule('parameterized-query');
    const txs = manager.getModule('TransactionManager');
    const pool = manager.getModule('connection-manager');
    const q = (sql, params = []) => parameterized.execute(sql, params);
    const entities = new EntitiesController();
    await entities.initialize(manager);
    const allIds = (await q('SELECT ID FROM ENTITIES ORDER BY ID LIMIT 250')).rows.map(row => String(row[0]));
    assert.ok(allIds.length > 10);
    const expectedEntities = (await q('SELECT ID FROM ENTITIES ORDER BY ID LIMIT 250')).rows.map(row => String(row[0]));
    const oneId = allIds[0];
    await measure('entity_cached', 100, () => entities.findById(oneId), row => assert.equal(String(row.get('ID')), oneId));
    await measure('entity_uncached', 100, () => entities.findById(oneId, { skipCache: true }), row => assert.equal(String(row.get('ID')), oneId));
    await measure('entity_lookup_' + allIds.length, 7, async () => {
        if (entities.findByIds) return entities.findByIds(allIds);
        const rows = [];
        for (const id of allIds) rows.push(await entities.findById(id, { skipCache: true }));
        return rows;
    }, rows => assert.deepEqual(rows.map(row => String(row.get('ID'))), expectedEntities));
    await measure('reserve_release', 100, async () => { const c = await pool.getConnection(); await pool.releaseConnection(c); });
    await measure('transaction_empty', 30, () => txs.executeTransaction(async () => 1));
    await txs.executeTransaction(async tx => {
        await tx.execute('CREATE TABLE PERF_FIXTURE (ID INTEGER PRIMARY KEY, LABEL VARCHAR(32), SCORE DOUBLE, FLAG BOOLEAN, COUNTER INTEGER)');
        await tx.execute("INSERT INTO PERF_FIXTURE SELECT X, 'row-' || X, X / 7.0, CASE WHEN MOD(X, 2) = 0 THEN TRUE ELSE FALSE END, 0 FROM UNNEST(SEQUENCE_ARRAY(1, 20000, 1)) AS T(X)");
    });
    const sql = 'SELECT ID, LABEL, SCORE, FLAG FROM PERF_FIXTURE ORDER BY ID';
    const reference = (await q(sql)).rows;
    assert.equal(reference.length, 20000);
    await measure('full_scan_20k', 9, async () => (await parameterized.execute(sql, [], { batchRows: true })).rows,
        rows => assert.deepEqual(rows, reference));
    await measure('stream_first_1k', 9, async () => {
        for await (const batch of queries.executeStreamingQuery(sql, 1000)) return batch.rows;
    }, rows => assert.deepEqual(rows, reference.slice(0, 1000)));
    const ids = Array.from({ length: 250 }, (_, i) => 1 + i * 7);
    await measure('concurrent_reads_4', 7, async () => {
        for (let i = 0; i < ids.length; i += 4) {
            const group = ids.slice(i, i + 4);
            const results = await Promise.all(group.map(id => q('SELECT ID FROM PERF_FIXTURE WHERE ID = ?', [id])));
            assert.deepEqual(results.map(r => Number(r.rows[0][0])), group);
        }
    });
    const batch = { sql: 'UPDATE PERF_FIXTURE SET COUNTER = COUNTER + 1 WHERE ID = ?', parameterSets: ids.map(id => [id]) };
    await measure('transaction_write_250', 9, () => txs.executeTransaction(async tx => {
        if (tx.executeWriteBatch) return [...await tx.executeWriteBatch(batch)];
        const result = await tx.executeBatch(batch);
        assert.equal(result.successCount, ids.length);
        return result.results.map(row => row.affectedRows);
    }), counts => assert.deepEqual(counts, ids.map(() => 1)));
    assert.deepEqual((await q('SELECT ID, COUNTER FROM PERF_FIXTURE WHERE COUNTER <> 0 ORDER BY ID')).rows.map(row => row.map(Number)),
        ids.map(id => [id, 11]));
    const { IdGenTableController } = await import(pathToFileURL(join(root, 'dist/tables/id-gen-table/IdGenTableController.js')));
    const sequences = new IdGenTableController();
    await sequences.initialize(manager);
    for (let index = -2; index < 5; index++) {
        await sequences.initializeSequence(`perf-sequence-${index}`, {startValue: 0});
    }
    await measure('allocate_100_ids', 5, index => Promise.all(
        Array.from({length: 100}, () => sequences.generateId(`perf-sequence-${index}`))),
        rows => assert.deepEqual(rows.map(row => row.id).sort((a,b) => a-b), Array.from({length: 100}, (_, index) => index)));
    for (let index = -2; index < 5; index++) {
        await sequences.initializeSequence(`perf-range-${index}`, {startValue: 0});
    }
    await measure('reserve_100_ids', 5,
        index => sequences.generateBatchIds(`perf-range-${index}`, {count: 100, returnIds: true}),
        result => assert.deepEqual(result.ids, Array.from({length: 100}, (_, i) => i)));
    for (let index = -2; index < 5; index++) {
        for (const prefix of ['perf-sequence-', 'perf-range-']) {
            const status = await q('SELECT ID_GEN FROM ID_GEN_TABLE WHERE ID = ?', [prefix + index]);
            assert.equal(String(status.rows[0][0]), '100');
        }
    }
    const schema = manager.getModule('schema-analyzer');
    await measure('schema_cold', 5, async () => { await schema.clearCache(); return schema.analyzeSchema(); },
        result => assert.ok(result.tables.some(table => table.name === 'ENTITIES')));
    await measure('schema_warm', 50, () => schema.analyzeSchema(), result => assert.ok(result.tables.length > 0));
    const reporter = manager.getModule('database-reporter');
    mkdirSync(join(scratch, 'reports'));
    await measure('schema_report_json', 9, () => reporter.generateSchemaReport({ format: 'json', outputDir: join(scratch, 'reports') }),
        path => assert.ok(JSON.parse(readFileSync(path, 'utf8')).schema.tables.some(table => table.name === 'ENTITIES')));
} finally {
    await manager?.destroy();
    rmSync(scratch, { recursive: true, force: true });
}
// All results and JDBC cleanup have finished. The native bridge may retain handles.
process.stdout.write('', () => process.exit(0));
