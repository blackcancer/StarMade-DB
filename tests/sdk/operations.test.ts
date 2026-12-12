import {expect} from 'chai';
import assert from 'node:assert/strict';
import {QueryExecutionError,createTestWorld,withDatabase} from '../../src/core/index.js';
import {retryRead} from '../../src/sdk/Operations.js';

describe('Bounded retry',()=>{
    it('replays classified reads only, with bounded attempts',async()=>{
        const transient=new QueryExecutionError('SELECT 1','serialization',[],'40001');
        let calls=0;
        expect(await retryRead(async()=>{if(++calls===1)throw transient;return 7;},2)).to.equal(7);
        for(const error of [Error('timeout 40001'),new QueryExecutionError('SELECT 1','syntax',[],'42000'),transient]){
            calls=0;
            await assert.rejects(retryRead(async()=>{calls++;throw error;},3),e=>e===error);
            expect(calls).to.equal(error===transient?3:1);
        }
        for(const n of [0,4,1.2])await assert.rejects(retryRead(async()=>0,n),/attempts/);
    });
});

describe('Graceful shutdown',function(){
    this.timeout(30000);
    it('identifies active cursors and transactions and prevents new leases',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const stream=db.queries.executeStreamingQuery('SELECT ID FROM ENTITIES',1);
                await stream.next();
                const pool=db.queries.getConnectionManager()!;
                await assert.rejects(pool.getConnection({maxQueue:-1}));
                await assert.rejects(pool.drain(-1),/grace/);
                await assert.rejects(pool.drain(1.5),/grace/);
                await db.atomic(async tx=>{
                    const leaks=await db.drain(2);
                    expect(leaks.map(item=>item.owner).sort()).to.deep.equal(['cursor','transaction']);
                    expect(leaks.every(item=>item.elapsedMs>=0)).to.equal(true);
                    await assert.rejects(db.select('ENTITIES',['ID']));
                    await tx.select('ENTITIES',['ID']);
                });
                const waiting=db.drain(500);
                await stream.return();
                expect(await waiting).to.deep.equal([]);
            });
            const primary=Error('primary');
            await assert.rejects(withDatabase(world.config,async db=>{
                const destroy=db.manager.destroy.bind(db.manager);
                db.manager.destroy=async()=>{await destroy();throw Error('cleanup');};
                throw primary;
            }),err=>err===primary);
            await assert.rejects(withDatabase(world.config,async db=>{
                const destroy=db.manager.destroy.bind(db.manager);
                db.manager.destroy=async()=>{await destroy();throw Error('cleanup');};
            }),/cleanup/);
        }finally{await world.close();}
    });
});

describe('Scoped structural and statistical caches',function(){
    this.timeout(30000);
    it('measures selected columns, keeps independent generations and separates estimates',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const read=()=>db.profileTable('FLEETS',['NAME','COMMAND'],{preset:'full',maxRows:100,cache:true});
                const first=await db.trace(read);
                expect(first.queries).to.equal(3);
                expect(first.value.columns[0]).to.include({column:'NAME',distinct:'1',source:'measured'});
                expect(first.value.columns[0].top).to.deep.equal([{value:'Fixture Fleet',count:'1'}]);
                expect(first.value.columns[1].source).to.equal('binary');
                first.value.columns.length=0;
                expect((await db.trace(read)).queries).to.equal(0);
                expect((await read()).columns).to.have.length(2);
                const metadata=await db.trace(()=>db.profileTable('FLEETS',['NAME']));
                expect(metadata.queries).to.equal(0);
                expect(metadata.value.total).to.equal(null);
                expect(metadata.value.columns[0].source).to.equal('unavailable');
                const limited=await db.profileTable('FLEETS',['NAME'],{preset:'full',maxRows:0});
                expect(limited.columns[0].source).to.equal('row-limit');
                const bounded=await db.trace(()=>db.profileTable('FLEETS',['NAME'],{preset:'full',maxDistinct:0,cache:true}));
                expect(bounded.queries).to.equal(2);
                expect(bounded.value.columns[0]).to.deep.include({distinct:'1',source:'distinct-limit',top:[]});
                const allowed=await db.profileTable('FLEETS',['NAME'],{preset:'full',maxDistinct:1,cache:true});
                expect(allowed.columns[0].top).to.deep.equal([{value:'Fixture Fleet',count:'1'}]);
                await db.profileTable('FLEETS',['NAME'],{cache:true});
                for(const invalid of [NaN,Infinity,-1,1.5]){
                    await assert.rejects(db.profileTable('FLEETS',['NAME'],{cache:true,maxRows:invalid}),/budget/);
                    await assert.rejects(db.profileTable('FLEETS',['NAME'],{cache:true,maxDistinct:invalid}),/budget/);
                }
                const balanced=await db.profileTable('FLEETS',['NAME'],{preset:'balanced'});
                expect(balanced.columns[0].source).to.equal('unavailable');
                expect(balanced.total).to.equal('1');
                const empty=await db.profileTable('VISIBILITY',['X'],{preset:'full'});
                expect(empty.columns[0].top).to.deep.equal([]);
                const fleet=await db.selectRetryable('FLEETS',['ID'],{where:{ID:'1'}});
                expect(fleet).to.deep.equal([{ID:'1'}]);
                expect((await db.schemaSnapshot()).version).to.equal(1);
                const structure=await db.schemaSnapshot({cache:true});
                structure.columns.length=0;
                expect((await db.trace(()=>db.schemaSnapshot({cache:true}))).queries).to.equal(0);
                expect((await db.schemaSnapshot({cache:true})).columns.length).to.be.greaterThan(1);
                await db.atomic(tx=>tx.renameFleet(1,'Fixture Fleet','new'));
                expect((await read()).columns[0].top[0].value).to.equal('new');
                expect((await db.trace(()=>db.schemaSnapshot({cache:true}))).queries).to.equal(0);
                await db.profileTable('ENTITIES',['ID'],{preset:'balanced',cache:true});
                db.invalidate(['ENTITIES']);
                expect((await db.trace(read)).queries).to.equal(0);
                expect((await db.trace(()=>db.profileTable('ENTITIES',['ID'],{preset:'balanced',cache:true}))).queries).to.equal(1);
                db.invalidate();
                expect((await db.trace(()=>db.schemaSnapshot({cache:true}))).queries).to.equal(3);
                expect((await db.trace(read)).queries).to.equal(3);
                for(const options of [{maxRows:-1},{maxRows:1.5},{timeoutMs:0},{timeoutMs:1.5},{preset:'bad'}])
                    await assert.rejects(db.profileTable('FLEETS',['NAME'],options as any));
                await assert.rejects(db.profileTable('FLEETS',[]));
                await assert.rejects(db.profileTable('FLEETS',['NAME','NAME']));
                await assert.rejects(db.profileTable('FLEETS',['unknown' as any]));
            });
        }finally{await world.close();}
    });
});

import {ProfileCache} from '../../src/sdk/Profile.js';

describe('Profile cache lifecycle',()=>{
    it('evicts old options and detaches both slow and failed loads',async()=>{
        const cache=new ProfileCache();
        for(let i=0;i<33;i++)await cache.profile('FLEETS',String(i),async()=>i);
        expect(await cache.profile('FLEETS','0',async()=>42)).to.equal(42);
        for(const clear of [false,true]){
            const fail=async()=>{if(clear)cache.invalidate();throw Error('offline');};
            await assert.rejects(cache.schema(fail),/offline/);
            await assert.rejects(cache.profile('FLEETS','bad',fail),/offline/);
        }
        const slow=cache.schema(async()=>{cache.invalidate();return 'old';});
        expect(await slow).to.equal('old');
        expect(await cache.schema(async()=>'next')).to.equal('next');
    });
});
