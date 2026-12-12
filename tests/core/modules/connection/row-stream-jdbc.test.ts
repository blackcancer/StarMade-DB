import { strict as assert } from 'node:assert';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HSQLManager, QueryExecutor } from '../../../../src/core/index.js';
import { EntitiesController } from '../../../../src/tables/entities/EntitiesController.js';

/** Real driver tests against the test runner's temporary database. */
describe('JDBC streaming and write batches', function () {
    this.timeout(30000);
    let manager: HSQLManager;
    let query: QueryExecutor;
    let transactions: any;
    let scratch: string;
    before(async () => {
        scratch = mkdtempSync('/tmp/starmade-jdbc-stream-');
        cpSync('tests/sandbox', join(scratch, 'game'), { recursive: true });
        manager = new HSQLManager({
            starmadeDir: join(scratch, 'game'), worldName: 'test_world', connection: { readOnly: false },
            logging: { level: 'error', enableConsole: false, enableFile: false }
        });
        await manager.initialize();
        query = new QueryExecutor();
        await query.initialize(manager);
        manager.registerModule(query);
        transactions = manager.getModule('TransactionManager');
    });
    after(async () => {
        await manager?.destroy();
        rmSync(scratch, { recursive: true, force: true });
    });

    it('resumes short byte-limited frames on buffered and streamed reads',async()=>{
        const sql="SELECT X,CASE WHEN X=2 THEN REPEAT('t',600000) ELSE 'x' END AS PAYLOAD FROM UNNEST(SEQUENCE_ARRAY(1,5,1)) AS T(X)";
        const buffered=await query.executeQuery(sql,{batchRows:true});
        assert.deepEqual(buffered.rows.map(row=>row[0]),[1,2,3,4,5]);
        const sizes=[];
        for await(const part of query.executeStreamingQuery(sql,5))sizes.push(part.rows.length);
        assert.deepEqual(sizes,[2,3]);
    });

    it('streams bound values in a cursor, supports early close and rejects aborted requests',async()=>{
        const sql = 'SELECT X FROM UNNEST(SEQUENCE_ARRAY(1,5,1)) AS T(X) WHERE X > ? ORDER BY X';
        const controller = new AbortController();
        const cursor = query.executeStreamingQuery(sql,1,{parameters:[2],signal:controller.signal,requireCursor:true});
        const page = await cursor.next();
        assert.equal(page.value?.metadata.source,'cursor');
        assert.deepEqual(page.value?.rows,[[3]]);
        controller.abort();
        await assert.rejects(()=>cursor.next(),{name:'AbortError'});
        await assert.rejects(()=>query.executeStreamingQuery(sql,1,{parameters:[2],signal:controller.signal}).next(),{name:'AbortError'});
        const again=query.executeStreamingQuery(sql,2,{parameters:[3]});
        assert.deepEqual((await again.next()).value?.rows,[[4],[5]]);
        await again.return();
        assert.ok((await query.executeQuery('SELECT 1 FROM (VALUES(0)) AS T(X)')).rows.length);
    });

    for (const batchRows of [false, true]) {
        it(`reads exact JDBC values independently of legacy coercions (blocks=${batchRows})`, async () => {
            const executor: any = manager.getModule('parameterized-query');
            const sql = "SELECT CAST(NULL AS BOOLEAN) B, CAST(NULL AS DOUBLE) D, CAST(NULL AS SMALLINT) H, " +
                "CAST(NULL AS REAL) R, FALSE Z, CAST(0 AS DOUBLE) V, CAST(0 AS SMALLINT) W, " +
                "CAST(12345678901234567.89 AS DECIMAL(20,2)) N, CAST(-2.5 AS NUMERIC(8,3)) M, " +
                "CAST(NULL AS DECIMAL(8,2)) U, DATE '2026-01-03' DT, X'00FF' BIN, " +
                "CAST('9223372036854775807' AS BIGINT) L FROM (VALUES(0)) AS T(X)";
            const exact = await executor.execute(sql, [], { batchRows, exactValues: true });
            assert.deepEqual(exact.rows, [[null, null, null, null, false, 0, 0, '12345678901234567.89',
                '-2.500', null, '2026-01-03', new Int8Array([0, -1]), '9223372036854775807']]);
            const legacy = await executor.execute(sql, [], { batchRows });
            assert.deepEqual(legacy.rows[0].slice(0, 4), [false, 0, 0, 0]);
        });
    }

    it('limits parameterized results and separates exact, legacy and streaming reads', async () => {
        const sql = 'SELECT CAST(NULL AS BOOLEAN) AS B FROM ENTITIES LIMIT 3';
        const executor: any = manager.getModule('parameterized-query');
        assert.deepEqual((await executor.execute(sql, [], {maxRows: 1})).rows, [[false]]);
        await assert.rejects(() => executor.execute(sql, [], {maxRows: -1}));
        assert.deepEqual((await query.executeQuery(sql)).rows, [[false], [false], [false]]);
        const exact = await query.executeQuery(sql, {batchRows:true, exactValues:true});
        assert.deepEqual(exact.rows, [[null], [null], [null]]);
        assert.equal((await query.executeQuery(sql)).metadata.fromCache, true);
        const streamed: unknown[] = [];
        for await (const batch of query.executeStreamingQuery(sql, 2, {exactValues:true})) streamed.push(...batch.rows);
        assert.deepEqual(streamed, exact.rows);
    });

    it('isolates cached bytes, rows and columns from every caller', async () => {
        const read = () => query.executeQuery("SELECT X'0102' AS BIN FROM ENTITIES LIMIT 1", {enableCaching:true});
        for (const hit of [false, true, true]) {
            const result = await read();
            assert.equal(result.metadata?.fromCache, hit);
            assert.equal(result.rows[0][0][0], 1);
            assert.equal(result.columns[0].name, 'BIN');
            result.rows[0][0][0] = 9;
            result.columns[0].name = 'changed';
        }
    });

    it('matches JDBC coercions and aliases for full and partially consumed streams', async () => {
        const sql = "SELECT CAST(X AS INT) AS I, CAST(NULL AS INT) AS NI, CAST(X AS SMALLINT) AS H, TRUE AS B, " +
            "CAST(X AS REAL) AS F, CAST(X AS DOUBLE) AS D, CAST(4.5 AS DECIMAL(8,2)) AS N, " +
            "CAST(9007199254740993 AS BIGINT) AS BI, CAST(NULL AS VARCHAR(5)) AS NS, 'é🚀' AS TXT, " +
            "X'00FF' AS BIN, CAST(NULL AS VARBINARY(2)) AS NB, DATE '2026-01-03' AS DT, " +
            "TIME '12:34:56' AS TM, TIMESTAMP '2026-01-03 12:34:56.123' AS TS, ARRAY[1,2] AS AR " +
            "FROM UNNEST(SEQUENCE_ARRAY(1, 5, 1)) AS T(X) ORDER BY X";
        const expected = await query.executeQuery(sql, { enableCaching: false });
        assert.equal(expected.rows.length, 5);
        assert.equal(expected.rows[0][7], '9007199254740993');
        const batchLengths: number[] = [];
        const actual: unknown[][] = [];
        for await (const page of query.executeStreamingQuery(sql, 2)) {
            batchLengths.push(page.rows.length);
            assert.deepEqual(page.columns, expected.columns);
            actual.push(...page.rows);
        }
        assert.deepEqual(actual, expected.rows);
        assert.deepEqual(batchLengths, [2, 2, 1]);
        const cursor = query.executeStreamingQuery(sql, 2, { maxResultSize: 1 });
        assert.deepEqual((await cursor.next()).value?.rows, expected.rows.slice(0, 1));
        await cursor.return();
        assert.equal((await query.executeQuery('SELECT 1 FROM (VALUES(0)) AS T(X)')).rows.length, 1);
    });

    it('preserves the driver Float representation in a typed frame', async () => {
        // HSQLDB reports SQL REAL as DOUBLE in this driver. Exercise the bridge Float frame explicitly.
        const { createRowBatchReader } = await import('../../../../src/core/modules/connection/JDBCRowBatch.js');
        const pool: any = manager.getModule('connection-manager');
        const lease = await pool.getConnection();
        const statement = await lease.createStatement();
        try {
            const result = await statement.executeQuery('SELECT 1.25 AS F FROM (VALUES(0)) AS T(X)');
            try {
                const read = createRowBatchReader([{label: 'F', type: {name: 'Float'}}])!;
                assert.deepEqual(await read(result.resultSet, 1), [[1.25]]);
            } finally { result.resultSet.closeSync(); }
        } finally {
            await statement.close();
            await pool.releaseConnection(lease);
        }
    });

    it('handles repeated aliases and empty native results', async () => {
        const sql = 'SELECT 1 AS A, 2 AS A FROM (VALUES(0)) AS T(X)';
        const expected = await query.executeQuery(sql);
        const rows: unknown[][] = [];
        for await (const batch of query.executeStreamingQuery(sql, 10)) rows.push(...batch.rows);
        assert.deepEqual(rows, expected.rows);
        const exact = await query.executeQuery(sql,{batchRows:true,exactValues:true,enableCaching:false});
        assert.deepEqual(exact.rows,[[1,2]]);
        for await (const batch of query.executeStreamingQuery(sql,10,{exactValues:true})) {
            assert.deepEqual(batch.rows,[[1,2]]);
        }
        const noRows = query.executeStreamingQuery('SELECT ID FROM ENTITIES WHERE ID IS NULL');
        assert.equal((await noRows.next()).done, true);
    });

    it('returns independent models in input order on the real schema', async () => {
        const ids = (await query.executeQuery('SELECT ID FROM ENTITIES ORDER BY ID LIMIT 2')).rows.map(row => String(row[0]));
        const entities = new EntitiesController();
        await entities.initialize(manager);
        const expected = await Promise.all(ids.map(id => entities.findById(id, { skipCache: true })));
        const rows = await entities.findByIds([ids[1], ids[0], ids[1]]);
        assert.deepEqual(rows.map(row => row?.get('ID')), [expected[1]?.get('ID'), expected[0]?.get('ID'), expected[1]?.get('ID')]);
        assert.notEqual(rows[0], rows[2]);
    });

    it('returns native write counts and rolls back a partially failed batch', async () => {
        await transactions.executeTransaction(async (tx: any) => {
            await tx.execute('CREATE TABLE PERF_BATCH_TEST (ID INTEGER PRIMARY KEY, LABEL VARCHAR(20))');
            const counts = await tx.executeWriteBatch({
                sql: 'INSERT INTO PERF_BATCH_TEST VALUES (?, ?)', parameterSets: [[1, 'one'], [2, 'two']]
            });
            assert.deepEqual(Array.from(counts), [1, 1]);
        });
        await assert.rejects(() => transactions.executeTransaction((tx: any) => tx.executeWriteBatch({
            sql: 'INSERT INTO PERF_BATCH_TEST VALUES (?, ?)', parameterSets: [[3, 'three'], [1, 'duplicate']]
        })));
        assert.deepEqual((await query.executeQuery('SELECT ID FROM PERF_BATCH_TEST ORDER BY ID')).rows, [[1], [2]]);
    });
});

describe('Grouped schema count queries', () => {
    it('uses the same aggregate values and falls back on malformed or unsupported results', async () => {
        const { SchemaAnalyzer } = await import('../../../../src/core/modules/schema/SchemaAnalyzer.js');
        const schema: any = new SchemaAnalyzer();
        const columns = [{name: 'I'}, {name: 'J'}];
        const connection = {
            stream() {},
            execute: async (sql: string) => {
                assert.match(sql, /COUNT\(DISTINCT "J"\) AS C4/);
                return {rows: [[7, 5, 3, 4, 2]]};
            }
        };
        assert.deepEqual(await schema.getTableColumnCounts(connection, 'C', columns), [[7, 5, 3], [7, 4, 2]]);
        assert.equal(await schema.getTableColumnCounts(connection, 'C', columns.slice(0, 1)), undefined);
        assert.equal(await schema.getTableColumnCounts({...connection, execute: async () => ({rows: [[1]]})}, 'C', columns), undefined);
        assert.equal(await schema.getTableColumnCounts({...connection, execute: async () => {throw Error('unsupported');}}, 'C', columns), undefined);
    });
});
