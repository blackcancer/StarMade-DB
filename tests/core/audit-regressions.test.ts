import { expect } from 'chai';
import { describe, it } from 'mocha';
import { QueryExecutor } from '../../src/core/modules/query/QueryExecutor.js';
import { ConnectionManager } from '../../src/core/modules/connection/ConnectionManager.js';
import { TransactionManager } from '../../src/core/modules/transactions/TransactionManager.js';
import { QueryTimeoutError } from '../../src/core/errors.js';
import { FleetsModel } from '../../src/tables/fleets/FleetsModel.js';

const logger = new Proxy({}, { get: () => () => {} });
const result = (value: unknown) => ({ rows: [[value]], columns: [], executionTime: 0 });

function executor(execute: (...args: any[]) => Promise<any>) {
    const query: any = new QueryExecutor();
    query._initialized = true;
    query.logger = logger;
    query.connectionManager = {
        getConnection: async () => ({ execute }),
        releaseConnection: async () => {}
    };
    return query as QueryExecutor;
}

describe('Audit regressions', () => {
    it('keeps literal case and whitespace distinct in the query cache', async () => {
        let calls = 0;
        const q = executor(async sql => { calls++; return result(sql); });
        try {
            for (const literal of ['Alice', 'alice', 'a b', 'a  b']) {
                const sql = `SELECT '${literal}' FROM T`;
                expect((await q.executeQuery(sql)).rows).to.deep.equal([[sql]]);
            }
            expect(calls).to.equal(4);
        } finally { await q.destroy(); }
    });

    it('invalidates cached reads after a write', async () => {
        let value = 1;
        const q = executor(async sql => {
            if (sql.startsWith('UPDATE')) value = 2;
            return result(value);
        });
        try {
            await q.executeQuery('SELECT value FROM T');
            await q.executeQuery('UPDATE T SET value = 2');
            expect((await q.executeQuery('SELECT value FROM T')).rows).to.deep.equal([[2]]);
        } finally { await q.destroy(); }
    });

    it('validates queries even when metrics are disabled', async () => {
        let executed = false;
        const q: any = executor(async () => { executed = true; return result(1); });
        q.queryValidator = { validateQuery: async () => ({isValid: false, errors: [{message: 'forbidden'}]}) };
        try {
            let error: unknown;
            try { await q.executeQuery('DELETE FROM T', {enableMetrics: false}); }
            catch (caught) { error = caught; }
            expect(error).to.be.instanceOf(Error);
            expect(executed).to.equal(false);
        } finally { await q.destroy(); }
    });

    it('fails closed when the SQL validator itself fails', async () => {
        let executed = false;
        const q: any = executor(async () => { executed = true; return result(1); });
        q.queryValidator = {validateQuery: async () => { throw new Error('validator unavailable'); }};
        try {
            let error: unknown;
            try { await q.executeQuery('SELECT 1'); } catch (caught) { error = caught; }
            expect(error).to.be.instanceOf(Error);
            expect(executed).to.equal(false);
        } finally { await q.destroy(); }
    });

    it('preserves the configured timeout error and its original duration', async () => {
        const timeout = new QueryTimeoutError('SELECT 1', 5);
        const q = executor(async () => {throw timeout;});
        try {
            let error: unknown;
            try { await q.executeQuery('SELECT 1', {timeoutMs: 5}); } catch (caught) { error = caught; }
            expect(error).to.equal(timeout);
        } finally { await q.destroy(); }
    });

    it('streams batches using only the execution lease', async () => {
        const q: any = executor(async () => ({rows: [[1], [2], [3]], columns: [], executionTime: 0}));
        let leased = 0;
        const acquire = q.connectionManager.getConnection;
        q.connectionManager.getConnection = async () => {
            expect(++leased).to.equal(1);
            return acquire();
        };
        q.connectionManager.releaseConnection = async () => {leased--;};
        try {
            const batches = [];
            for await (const batch of q.executeStreamingQuery('SELECT 1', 2)) batches.push(batch.rows);
            expect(batches).to.deep.equal([[[1], [2]], [[3]]]);
            expect(leased).to.equal(0);
        } finally {await q.destroy();}
    });

    it('reserves a pooled connection before asynchronous health checks', async () => {
        const pool: any = new ConnectionManager();
        pool._initialized = true;
        pool.config = {enablePooling: true, maxPoolSize: 1};
        pool.logger = logger;
        const connection = {id: 'one', isActive: true, ping: async () => true};
        pool.connectionPool.set('one', {id: 'one', jdbcConnection: connection,
            state: 'connected', isReserved: false, useCount: 0, health: {isHealthy: true}});
        let waited = false;
        pool.waitForAvailableJDBCConnection = async () => { waited = true; return 'waiting'; };
        const results = await Promise.all([pool.getConnection(), pool.getConnection()]);
        expect(waited).to.equal(true);
        expect(results).to.deep.equal([connection, 'waiting']);
    });

    it('counts in-flight creations against pool capacity', async () => {
        const pool: any = new ConnectionManager();
        pool._initialized = true;
        pool.config = {enablePooling: true, maxPoolSize: 1};
        pool.logger = logger;
        let creations = 0;
        pool.createRealPoolConnection = async () => {
            creations++;
            await Promise.resolve();
            pool.connectionPool.set('one', {jdbcConnection: {id: 'one'}, health: {isHealthy: true}});
            return 'one';
        };
        pool.waitForAvailableJDBCConnection = async () => 'waiting';
        await Promise.all([pool.getConnection(), pool.getConnection()]);
        expect(creations).to.equal(1);
    });

    it('restores session settings before releasing a committed transaction', async () => {
        let state = {autoCommit: true, readOnly: false, isolationLevel: 2};
        const original = {...state};
        let released: unknown;
        const connection = {
            id: 'tx', getSessionState: async () => ({...state}),
            setAutoCommit: async (v: boolean) => {state.autoCommit = v;},
            setReadOnly: async (v: boolean) => {state.readOnly = v;},
            setTransactionIsolation: async (v: number) => {state.isolationLevel = v;},
            commit: async () => {}, rollback: async () => {}, close: async () => {}
        };
        const manager = new TransactionManager();
        await manager.initialize({getModule: name => name === 'connection-manager' ? {
            getConnection: async () => connection,
            releaseConnection: async () => {released = {...state};}
        } : undefined} as any);
        try {
            const tx = await manager.beginTransaction('audit', {readOnly: true});
            await tx.commit();
            expect(released).to.deep.equal(original);
        } finally { await manager.destroy(); }
    });

    it('can decode empty fleet remotes in native ESM', () => {
        expect(() => new FleetsModel().decodeRemotes()).not.to.throw();
    });
});

/** A streaming result must stop at consumer demand and return its lease on early exit. */
describe('Demand-driven SQL stream', () => {
    it('reads only the requested batch and releases on return', async () => {
        const q: any = executor(async () => { throw Error('materialized path'); });
        let reads = 0;
        let closed = false;
        q.connectionManager.getConnection = async () => ({
            async *stream() {
                try {
                    for (let id = 1; id <= 3; id++) {
                        reads++;
                        yield result(id);
                    }
                } finally { closed = true; }
            }
        });
        let releases = 0;
        q.connectionManager.releaseConnection = async () => { releases++; };
        try {
            const stream = q.executeStreamingQuery('SELECT 1', 1);
            expect((await stream.next()).value.rows).to.deep.equal([[1]]);
            expect(reads).to.equal(1);
            expect(releases).to.equal(0);
            await stream.return();
            expect(closed).to.equal(true);
            expect(releases).to.equal(1);
        } finally { await q.destroy(); }
    });
});

describe('SQL cursor error handling', () => {
    it('rejects non-read or invalid SQL and respects the concurrent limit', async () => {
        const q: any = executor(async () => result(1));
        try {
            for (const sql of [null, 'DELETE FROM T']) await expectRejection(q.executeStreamingQuery(sql).next(), /Streaming requires/);
            q.queryValidator = { validateQuery: async () => ({ isValid: false, errors: [{ message: 'denied' }] }) };
            await expectRejection(q.executeStreamingQuery('SELECT 1').next(), /denied/);
            q.queryValidator = undefined;
            q.config.maxConcurrentQueries = 0;
            await expectRejection(q.executeStreamingQuery('SELECT 1').next(), /concurrent/i);
        } finally { await q.destroy(); }
    });

    it('wraps driver errors and releases an acquired stream lease', async () => {
        const q: any = executor(async () => result(1));
        const error = new QueryTimeoutError('SELECT 1', 5);
        let releases = 0;
        q.connectionManager.releaseConnection = async () => { releases++; };
        try {
            q.connectionManager.getConnection = async () => { throw Error('acquire failed'); };
            await expectRejection(q.executeStreamingQuery('SELECT 1').next(), /acquire failed/);
            expect(releases).to.equal(0);
            q.connectionManager.getConnection = async () => ({
                async *stream() { throw error; }
            });
            try { await q.executeStreamingQuery('SELECT 1').next(); throw Error('expected failure'); }
            catch (caught) { expect(caught).to.equal(error); }
            expect(releases).to.equal(1);
        } finally { await q.destroy(); }
    });
});

/** Assert an expected rejection without swallowing a successful execution. */
async function expectRejection(promise: Promise<unknown>, message: RegExp): Promise<void> {
    try { await promise; }
    catch (error) { expect(String(error)).to.match(message); return; }
    throw Error('Expected request to reject');
}
