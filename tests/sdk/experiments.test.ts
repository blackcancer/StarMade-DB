import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BlueprintDocument,Tags,writeTo} from 'starmade-decoder';
import {createTestWorld,withDatabase} from '../../src/core/index.js';
import {blueprintPreview,processDocuments} from '../../src/sdk/Offline.js';

describe('Measured SDK paths',function(){
    this.timeout(30000);
    it('reuses detached content and bypasses custom settings and malformed revisions',()=>{
        const folder=mkdtempSync(join(tmpdir(),'sdk-preview-'));
        try{
            writeFileSync(join(folder,'header.smbph'),Buffer.alloc(36));
            const input=BlueprintDocument.fromFolder(folder).toBuffer();
            const preview=blueprintPreview();
            const first=preview.inspect(input);
            assert.equal(first.reused,false);
            assert.equal(first.entities.length,1);
            first.entities.length=0;
            first.bytes.fill(0);
            const second=preview.inspect(Buffer.from(input));
            assert.equal(second.reused,true);
            assert.deepEqual(second.bytes,input);
            assert.equal(second.entities.length,1);
            assert.equal(preview.inspect(input,{tagFactories:new Map()}).reused,false);
            assert.throws(()=>preview.inspect(Buffer.of(0)));
            assert.equal(preview.inspect(input).reused,true);
            preview.clear();
            assert.equal(preview.inspect(input).reused,false);
        }finally{rmSync(folder,{force:true,recursive:true});}
    });
    it('drains document workers on exit, cancellation and errors, retaining input order',async()=>{
        const folder=mkdtempSync(join(tmpdir(),'sdk-pool-'));
        try{
            const path=join(folder,'sample.tag');
            const bytes=writeTo(Tags.int(null,3));
            writeFileSync(path,bytes);
            const job={path,operation:'roundtrip',format:'tag'} as const;
            const jobs=[job,{...job,path:path+'-missing'},job];
            const results=[];
            for await(const result of processDocuments(jobs))results.push(result);
            const live=new AbortController();
            const ordered=[];
            for await(const item of processDocuments(jobs,{signal:live.signal}))ordered.push(item.ok);
            assert.deepEqual(ordered,[true,false,true]);
            assert.deepEqual(results.map(r=>r.ok),[true,false,true]);
            assert.ok(results[0].ok);
            assert.deepEqual(Buffer.from(results[0].bytes!),bytes);
            const stopped=new AbortController();
            stopped.abort();
            await assert.rejects(processDocuments(jobs,{signal:stopped.signal}).next(),{name:'AbortError'});
            const abort=new AbortController();
            const cursor=processDocuments(jobs,{concurrency:1,signal:abort.signal});
            const pending=cursor.next();
            abort.abort();
            await assert.rejects(pending,{name:'AbortError'});
            for await(const item of processDocuments(jobs)){assert.ok(item.ok);break;}
            function* broken(){throw Error('source');}
            await assert.rejects(processDocuments(broken()).next(),/source/);
            await assert.rejects(processDocuments([],{concurrency:0}).next());
        }finally{rmSync(folder,{force:true,recursive:true});}
    });
    it('reads compact fleet rosters and exact bounded spheres in one query each',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                await assert.rejects(db.fleetRosters([1]));
                const pq=db.manager.getModule<any>('parameterized-query');
                const sql='SELECT V FROM UNNEST(SEQUENCE_ARRAY(1,2050,1)) AS T(V)';
                for(const blockSize of [32,512,2048,4096]){
                    const result=await pq.execute(sql,[],{batchRows:true,blockSize});
                    assert.deepEqual(result.rows.map(([v]:number[])=>v),Array.from({length:2050},(_,i)=>i+1));
                }
                for(const blockSize of [1.5,0,4097])await assert.rejects(pq.execute(sql,[],{batchRows:true,blockSize}));
                const plan=await db.explainSelect('ENTITIES',['UID'],{where:{UID:'private-value'}});
                assert.ok(plan.access.length);
                assert.ok(!JSON.stringify(plan).includes('private-value'));
                await assert.rejects(db.explainSelect('ENTITIES',['INVALID' as any]));
                assert.equal(await db.fleetRoster(999),null);
                const roster=await db.trace(()=>db.fleetRoster(1),1);
                assert.equal(roster.queries,1);
                assert.deepEqual(roster.value,{id:'1',name:'Fixture Fleet',entityIds:['10','9007199254740993'],hasMore:false});
                assert.equal((await db.fleetRoster(1,1))!.hasMore,true);
                await db.queries.executeQuery('INSERT INTO FLEETS(ID,FLAGSHIP_ID) VALUES (2,10)');
                assert.deepEqual(await db.fleetRoster(2),{id:'2',name:null,entityIds:[],hasMore:false});
                await db.queries.executeQuery('INSERT INTO SECTORS(ID,X,Y,Z) VALUES (10,3,4,0),(11,4,4,4),(12,0,0,0),(13,-2147483648,2147483647,0),(14,0,0,0)');
                const center={x:0,y:0,z:0,radius:5};
                const scan=await db.trace(()=>db.nearbySectors(center),1);
                assert.equal(scan.queries,1);
                assert.deepEqual(scan.value.rows.map(r=>r.ID),['12','14','10']);
                assert.equal(scan.value.hasMore,false);
                assert.equal((await db.nearbySectors(center,1)).hasMore,true);
                assert.equal((await db.nearbySectors({x:-2147483648,y:2147483647,z:0,radius:0})).rows[0].ID,'13');
                for(const radius of [-1,1.2,2147483648])await assert.rejects(db.nearbySectors({...center,radius}));
                for(const x of [-2147483649,2147483648])await assert.rejects(db.nearbySectors({...center,x}));
            });
            await withDatabase(world.config,async db=>{
                assert.deepEqual(await db.fleetRosters([]),[]);
                await assert.rejects(db.fleetRosters(Array(101).fill(1)));
                const all=await db.fleetRosters([1,2,999,1],1);
                assert.deepEqual(all,await Promise.all([1,2,999,1].map(id=>db.fleetRoster(id,1))));
                assert.notEqual(all[0]!.entityIds,all[3]!.entityIds);
                const pool=db.queries.getConnectionManager()!;
                const original=pool.getConnection;
                const release=pool.releaseConnection;
                let released=false;
                try{
                    pool.getConnection=async()=>({} as any);
                    pool.releaseConnection=async()=>{released=true;};
                    await assert.rejects(db.fleetRosters([1]),/unavailable/);
                    assert.ok(released);
                }finally{pool.getConnection=original;pool.releaseConnection=release;}
            });
        }finally{await world.close();}
    });
});

it('applies repeated catalogue edits in order and fails before exceeding the budget',async()=>{
    const {BlockConfig,BlockDefinition,prepareCataloguePatch}=await import('../../src/sdk/Offline.js');
    const config=BlockConfig.fromBlocks([BlockDefinition.create({id:1,name:'A',xmlTypeName:'A'})]);
    const changes=['B','C'].map(name=>({id:1,update:{name}}));
    const patch=prepareCataloguePatch(config,changes);
    assert.equal(patch.apply(config).all[0].name,'C');
    assert.equal(config.all[0].name,'A');
    assert.throws(()=>prepareCataloguePatch(config,changes,1),{code:'E_LIMIT'});
});
