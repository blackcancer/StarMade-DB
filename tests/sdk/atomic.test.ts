import assert from 'node:assert/strict';
import {createTestWorld, withDatabase, type WriteSession} from '../../src/core/index.js';
import {batchCounts} from '../../src/sdk/WriteSession.js';

describe('Atomic SDK operations',function(){
    this.timeout(60000);
    it('never promotes ambiguous or failed JDBC counts to successful writes',()=>{
        assert.deepEqual(batchCounts([1,0,-2],3),[1,0,null]);
        assert.throws(()=>batchCounts([1],2),/incomplete/);
        assert.throws(()=>batchCounts([-3],1),/failed/);
    });
    it('deduplicates sectors, protects newer timestamps and rolls back a failed operation',async()=>{
        const world=await createTestWorld();
        const point={x:1,y:2,z:-3};
        try{
            await world.seedFleet();
            await withDatabase(world.config,db=>assert.rejects(db.atomic(async()=>0),/writable/));
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                let leaked!:WriteSession;
                const id='9007199254740993';
                await db.atomic(async tx=>{
                    leaked=tx;
                    assert.deepEqual(await tx.observe(id,[],10),[]);
                    assert.deepEqual(await tx.observe(id,[point,point,{...point,x:5}],10),[1,1]);
                    assert.deepEqual(await tx.observe(id,[point],9),[0]);
                    assert.deepEqual(await tx.observe(id,[point],10),[0]);
                    assert.deepEqual(await tx.observe(42,[point],100),[1]);
                    assert.deepEqual(await tx.observe(id,[point],11),[1]);
                    const observed=await tx.select('VISIBILITY',['X','TIMESTAMP'],{where:{ID:id},orderBy:'X'});
                    assert.deepEqual(observed,[{X:1,TIMESTAMP:'11'},{X:5,TIMESTAMP:'10'}]);
                });
                await assert.rejects(leaked.select('VISIBILITY',['ID']));
                await assert.rejects(db.atomic(async tx=>{
                    await tx.observe(42,[point],101);
                    await tx.observe(42,[{...point,z:2**31}],0);
                }));
                assert.deepEqual(await db.select('VISIBILITY',['TIMESTAMP'],{where:{ID:'42'}}),[{TIMESTAMP:'100'}]);
                await db.atomic(async tx=>{
                    assert.deepEqual(await tx.renameFleet(123,null,'test'),{status:'missing'});
                    assert.deepEqual(await tx.renameFleet(1,'Fixture Fleet','Fixture Fleet'),{status:'unchanged'});
                    assert.deepEqual(await tx.renameFleet(1,'Fixture Fleet',null),{status:'updated'});
                    assert.deepEqual(await tx.renameFleet(1,'Fixture Fleet','overwrite'),{status:'conflict',field:'NAME',actual:null});
                    assert.deepEqual(await tx.renameFleet(1,null,'new'),{status:'updated'});
                    assert.deepEqual(await tx.renameFleet(1,'new ','new'),{status:'conflict',field:'NAME',actual:'new'});
                });
                await assert.rejects(db.atomic(tx=>tx.renameFleet(1,'new','a'.repeat(129))));
                await assert.rejects(db.atomic(tx=>tx.renameFleet(1,'new',42 as any)));
                const first=await db.atomic(tx=>tx.expiredObservations(id,12,{limit:1}));
                assert.deepEqual(first.rows,[{X:1,Y:2,Z:-3,TIMESTAMP:'11'}]);
                assert.deepEqual(first.next,{X:1,Y:2,Z:-3});
                await db.atomic(async tx=>{
                    await tx.observe(id,[point],12);
                    assert.deepEqual(await tx.removeObservations(id,first.rows),[0]);
                    const last=await tx.expiredObservations(id,12,{limit:1,after:first.next});
                    assert.equal(last.next,undefined);
                    assert.deepEqual(await tx.removeObservations(id,last.rows),[1]);
                    assert.deepEqual(await tx.removeObservations(id,last.rows),[0]);
                    assert.deepEqual(await tx.expiredObservations(id,12),{rows:[],next:undefined});
                    assert.deepEqual(await tx.removeObservations(id,[]),[]);
                });
                for(const limit of [0,1.5,1001]) await assert.rejects(db.atomic(tx=>tx.expiredObservations(id,12,{limit})));
                const points=Array.from({length:105},(_,x)=>({...point,x}));
                await assert.rejects(db.atomic(async tx=>{
                    assert.deepEqual(await tx.observe(77,points,100),points.map(()=>1));
                    throw new Error('Cancel after chunk two');
                }),/Cancel after chunk two/);
                assert.deepEqual(await db.select('VISIBILITY',['X'],{where:{ID:'77'}}),[]);
                const key={ID:5,SYS_X:1,SYS_Y:2,SYS_Z:3};
                await db.atomic(async tx=>{
                    await tx.incrementNPC(key,'FLEET_SPAWNS',3);
                    await tx.incrementNPC({...key,SYS_Z:-1},'ENTITY_SPAWNS',2);
                });
                await Promise.all([1,2].map(()=>db.atomic(tx=>tx.incrementNPC(key,'FLEET_SPAWNS'))));
                assert.deepEqual(await db.select('NPC_STATS',['FLEET_SPAWNS','ENTITY_SPAWNS'],{where:key}),
                    [{FLEET_SPAWNS:5,ENTITY_SPAWNS:0}]);
                assert.deepEqual(await db.select('NPC_STATS',['FLEET_SPAWNS','ENTITY_SPAWNS'],{where:{...key,SYS_Z:-1}}),
                    [{FLEET_SPAWNS:0,ENTITY_SPAWNS:2}]);
                await assert.rejects(db.atomic(tx=>tx.incrementNPC(key,'other' as any)));
                await assert.rejects(db.atomic(tx=>tx.incrementNPC(key,'FLEET_SPAWNS',0)));
                await assert.rejects(db.atomic(tx=>tx.incrementNPC({...key,ID:1.5},'FLEET_SPAWNS')));
            });
        }finally{await world.close();}
    });
});
