import assert from 'node:assert/strict';
import sinon from 'sinon';
import { ControllerClasses, createTestWorld, StarMadeDB } from '../../src/core/index.js';

describe('SDK scope and diagnostics', function () {
    this.timeout(30000);
    it('retries failed initialization and closes pending controllers exactly once', async () => {
        const world = await createTestWorld();
        const db = await StarMadeDB.open(world.config);
        const init = sinon.stub(ControllerClasses.ENTITIES.prototype, 'initialize');
        init.onFirstCall().rejects(Error('transient'));
        init.callThrough();
        const destroy = sinon.spy(db.manager, 'destroy');
        try {
            const results = await Promise.allSettled([db.controller('ENTITIES'), db.controller('ENTITIES')]);
            assert.deepEqual(results.map(r => r.status), ['rejected','rejected']);
            assert.equal(init.callCount, 1);
            const c = await db.controller('ENTITIES');
            const pending = db.controller('FLEETS');
            const broken = sinon.stub(ControllerClasses.PLAYERS.prototype, 'initialize').rejects(Error('closing'));
            const failed = assert.rejects(() => db.controller('PLAYERS'), /closing/);
            try { await Promise.all([db.close(), db.close(), pending, failed]); }
            finally { broken.restore(); }
            assert.equal(destroy.callCount, 1);
            await assert.rejects(() => db.controller('ENTITIES'), /closed/);
            await assert.rejects(() => c.findByIds([]));
        } finally {
            init.restore();
            destroy.restore();
            await db.close();
            await world.close();
        }
    });
});

describe('Scoped parameterized reads', function () {
    this.timeout(30000);
    it('isolates nested task counters, redacts SQL and detects N+1 reads', async () => {
        const world = await createTestWorld();
        try {
            await StarMadeDB.withDatabase(world.config, async db => {
                const read = () => db.select('ENTITIES', ['ID'], {where:{UID:'private-label'}});
                const [trace, other] = await Promise.all([
                    db.trace(async () => { await read(); await read(); return 42; }),
                    db.trace(() => db.selectByIds('ENTITIES', ['ID'], Array.from({length:101},(_,i)=>i)))
                ]);
                assert.equal(trace.value, 42);
                assert.equal(trace.queries, 2);
                assert.equal(trace.duplicates, 1);
                assert.equal(other.queries, 2);
                assert.equal(other.duplicates, 0);
                assert.notEqual(trace.traceId, other.traceId);
                assert.ok(trace.jdbcMs >= 0 && trace.poolMs >= 0 && trace.p95Ms >= trace.p50Ms);
                assert.equal(JSON.stringify(trace).includes('private-label'), false);
                assert.equal(JSON.stringify(trace).includes('SELECT'), false);
                assert.equal((await db.trace(async () => null)).queries, 0);
                await assert.rejects(() => db.trace(read, 0), /budget/);
                await assert.rejects(() => db.trace(read, -1), /budget/);
                await assert.rejects(() => db.trace(() => db.manager.getModule<any>('parameterized-query')!.execute('SELECT ID FROM MISSING_TABLE', [])));
            });
        } finally { await world.close(); }
    });
});

describe('Trace result metrics',function(){
    this.timeout(30000);
    it('measures result bytes and reader selection without publishing values',async()=>{
        const {channel}=await import('node:diagnostics_channel');
        const events=channel('starmade-db.query');
        const messages:any[]=[];
        const record=(message:any)=>messages.push(message);
        const world=await createTestWorld();
        events.subscribe(record);
        try{
            await world.seedFleet();
            await StarMadeDB.withDatabase(world.config,async db=>{
                const report=await db.trace(async()=>{
                    await db.select('ENTITIES',['UID']);
                    await db.manager.getModule<any>('parameterized-query').execute(
                        "SELECT TRUE AS B,1 AS I,CAST(NULL AS INTEGER) AS N,X'0102' AS D,'α' AS S FROM (VALUES(0)) AS T(X)",[]);
                });
                const ends=messages.filter(m=>m.phase==='end'&&m.traceId===report.traceId);
                assert.deepEqual(ends.map(m=>m.reader),['block','disabled']);
                assert.equal(ends[1].bytes,13);
                assert.equal(report.bytes,ends[0].bytes+13);
                assert.ok(report.mappingMs>0);
                assert.ok(!JSON.stringify(messages).includes('fixture-flagship'));
                assert.ok(!JSON.stringify(messages).includes('SELECT'));
            });
        }finally{events.unsubscribe(record);await world.close();}
    });
});
