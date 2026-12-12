import assert from 'node:assert/strict';
import sinon from 'sinon';
import fs,{writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestWorld,withDatabase,createReadWorker} from '../../src/core/index.js';
import {managerOptions} from '../../src/sdk/Startup.js';
import {runCLI} from '../../src/sdk/cli.js';

describe('Startup, scoped workers and grouped JDBC writes',function(){
    this.timeout(60000);
    afterEach(()=>sinon.restore());
    it('applies explicit limits, reports durations without paths and measures disposable CLI startup',async()=>{
        const world=await createTestWorld();
        try{
            for(const [poolProfile,limit] of Object.entries({minimal:1,interactive:2,analytics:2,bulk:1,map:3,balanced:2})){
                assert.equal(managerOptions({...world.config,poolProfile} as any).connection?.maxConcurrentConnections,limit);
            }
            assert.throws(()=>managerOptions({...world.config,poolProfile:'constructor' as any}),/profile/);
            await withDatabase({...world.config,poolProfile:'minimal',connection:{maxConcurrentConnections:2},benchmarkStartup:true},async db=>{
                assert.equal(db.manager.getConfiguration().connection.maxConcurrentConnections,2);
                const report=db.startupReport()!;
                assert.ok(Object.isFrozen(report));
                assert.equal(Object.keys(report).length,7);
                assert.ok(Object.values(report).every(n=>Number.isFinite(n)&&n>=0));
                assert.equal(db.recommendPoolConfig().maxConcurrentConnections,1);
                const pool=db.queries.getConnectionManager()!;
                const a=await pool.getConnection(),b=await pool.getConnection();
                const c=pool.getConnection();
                assert.deepEqual(db.recommendPoolConfig(),{reservedConnections:2,waiting:1,poolSingleConnection:true,peakDemand:3,maxConcurrentConnections:3});
                await pool.releaseConnection(a);
                await pool.releaseConnection(await c);
                await pool.releaseConnection(b);
                assert.equal(db.recommendPoolConfig().maxConcurrentConnections,3);
            });
            await withDatabase({...world.config,poolProfile:'bulk'},async db=>{
                const pool=db.queries.getConnectionManager()!;
                const first=await pool.getConnection();
                const queued=pool.getConnection();
                assert.equal(pool.queueDepth,1);
                await pool.releaseConnection(first);
                const next=await queued;
                assert.equal(next,first);
                await pool.releaseConnection(next);
                assert.equal(pool.getStats().totalConnections,1);
            });
            const log=sinon.stub(console,'log');
            assert.equal(await runCLI(['doctor','missing','unused','--benchmark']),0);
            assert.ok(JSON.parse(log.lastCall.args[0]).firstQueryMs>=0);
        }finally{await world.close();}
    });
    it('binds nullable strings exactly, rejects mixed rows and rolls back constraint failures',async()=>{
        const world=await createTestWorld();
        try{
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                assert.equal(db.startupReport(),undefined);
                const transactions=db.manager.getModule<any>('TransactionManager');
                const sql='INSERT INTO SDK_BATCH VALUES(?,?)';
                const run=(parameterSets:any[][])=>transactions.executeTransaction((tx:any)=>tx.executeWriteBatch({sql,parameterSets,groupedStrings:true}));
                await transactions.executeTransaction((tx:any)=>tx.execute('CREATE TABLE SDK_BATCH(ID BIGINT PRIMARY KEY,N VARCHAR(20))',[]));
                assert.deepEqual(Array.from(await run([['9007199254740993',null],['2','é']])),[1,1]);
                await assert.rejects(run([['3','ok'],['2','dup']]));
                await assert.rejects(run([['4',true]]),/nullable strings/);
                await assert.rejects(run([[]]),/nullable strings/);
                const pool=db.queries.getConnectionManager()!;
                const lease=await pool.getConnection();
                try{
                    await assert.rejects(lease.executeWriteBatch!(sql,[],true),/nullable strings/);
                    await assert.rejects(lease.executeWriteBatch!(sql,[['1'],['2','3']],true),/nullable strings/);
                    assert.deepEqual((await lease.execute('SELECT CAST(ID AS VARCHAR(20)),N FROM SDK_BATCH ORDER BY ID')).rows,
                        [['2','é'],['9007199254740993',null]]);
                }finally{await pool.releaseConnection(lease);}
            });
        }finally{await world.close();}
    });
    it('rejects unsafe roots, locks, symlinks, invalid bounds and stale contents',async()=>{
        const world=await createTestWorld();
        const config=world.config;
        const dir=join(config.starmadeDir,'server-database',config.worldName);
        try{
            for(const worldName of ['../test','.','..'])await assert.rejects(createReadWorker({...config,worldName}),RangeError);
            await assert.rejects(createReadWorker({...config,idleMs:0}),RangeError);
            await writeFile(join(dir,'.lck'),'');
            await assert.rejects(createReadWorker(config),/unlocked/);
            await rm(join(dir,'.lck'));
            await symlink(dir,join(dir,'loop'));
            await assert.rejects(createReadWorker(config),/unlocked/);
            await rm(join(dir,'loop'));
            const handle=await createReadWorker(config);
            await writeFile(join(dir,'change'),'x');
            await assert.rejects(handle.select('ENTITIES',['ID']),/changed/);
            await handle.close();
        }finally{await world.close();}
    });
    it('discards a changed copy and detects external changes while the child starts',async()=>{
        const world=await createTestWorld();
        const config=world.config;
        const handle=await createReadWorker(config);
        const copy=fs.cp.bind(fs);
        try{
            const stub=sinon.stub(fs,'cp').callsFake(async(source,target,options)=>{
                await copy(source,target,options);
                await writeFile(join(String(target),'extra'),'unexpected');
            });
            await assert.rejects(handle.select('ENTITIES',['UID']),/during copy/);
            stub.restore();
            const result=handle.select('ENTITIES',['UID']);
            for(let n=0;n<400&&!handle.stats().running;n++)await delay(5);
            assert.equal(handle.stats().running,true);
            await writeFile(join(config.starmadeDir,'server-database',config.worldName,'extra'),'changed');
            await assert.rejects(result,/during read/);
            assert.equal(handle.stats().completed,0);
        }finally{await handle.close();await world.close();}
    });
    it('isolates reads, bounds admission, restarts on idle or failure and cancels pending requests',async()=>{
        const world=await createTestWorld();
        try{
            const ids=await world.seedFleet();
            const handle=await createReadWorker({...world.config,idleMs:80,capacity:2});
            try{
                assert.match(handle.revision,/^[0-9a-f]{64}$/);
                const first=handle.select('ENTITIES',['UID'],{limit:2});
                const controller=new AbortController();
                const second=handle.fleetRoster(ids.fleet,2,controller.signal);
                await assert.rejects(handle.select('ENTITIES',['ID']),/queue full/);
                controller.abort();
                await assert.rejects(second,/abort/i);
                assert.equal((await first).length,2);
                assert.ok(await handle.fleetRoster(ids.fleet));
                assert.equal(handle.stats().starts,1);
                await delay(200);
                assert.equal(handle.stats().running,false);
                await assert.rejects(handle.select('ENTITIES',[]),/rejected/);
                assert.equal(handle.stats().starts,2);
                const work=handle.select('ENTITIES',['ID']);
                for(let n=0;n<400&&!handle.stats().running;n++)await delay(5);
                assert.equal(handle.stats().running,true);
                const closed=handle.close();
                await assert.rejects(work,/closed/);
                await closed;
                assert.equal(handle.stats().pending,0);
                await assert.rejects(handle.fleetRoster(ids.fleet),/closed/);
            }finally{await handle.close();}
            const short=await createReadWorker({...world.config,timeoutMs:1});
            await assert.rejects(short.fleetRoster(ids.fleet),/timeout/i);
            await short.close();
        }finally{await world.close();}
    });
});
