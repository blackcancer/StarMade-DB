import assert from 'node:assert/strict';
import {probeDue,shareReport,assessSchema,createTestWorld,withDatabase,idWindow,admission,leanModules} from '../../src/core/index.js';
import {dependency,scope,changedTable} from '../../src/core/CacheScope.js';
import {EntitiesModel} from '../../src/tables/entities/EntitiesModel.js';
import {boundTable} from '../../src/sdk/BoundTable.js';
import {snapshotLookup} from '../../src/sdk/SnapshotLookup.js';

describe('SDK consistency and scheduling',function(){
    this.timeout(60000);
    it('uses exact keys and conservative SQL dependencies',()=>{
        for(const sql of ['SELECT * FROM A,B','SELECT * FROM A a, B b','SELECT * FROM A JOIN B','SELECT * FROM S.A','SELECT 1','SELECT * FROM (SELECT * FROM X)'])assert.equal(dependency(sql),undefined);
        assert.equal(dependency('SELECT ID,UID FROM ENTITIES WHERE ID=1'),'ENTITIES');
        assert.equal(changedTable('UPDATE PUBLIC.X SET ID=0'),undefined);
        assert.equal(scope().version(),0);
        const state=scope({});
        state.change('A');assert.equal(state.version('B'),0);
        state.change();assert.equal(state.version('A'),2);
        assert.equal(new EntitiesModel({ID:9223372036854775807n}).toJSON().ID,'9223372036854775807');
        assert.throws(()=>new EntitiesModel({ID:2**53}).toJSON());
    });
    it('preserves independent FIFO reservations and permits when callers fail',async()=>{
        assert.deepEqual(leanModules(),{enableRelationshipAnalysis:false,enableAdvancedCaching:false,enableMetricsCollection:false});
        assert.equal(leanModules({enableAdvancedCaching:true}).enableAdvancedCaching,true);
        for(const delay of [1.5,-1,1001])assert.throws(()=>idWindow({} as any,'test',delay));
        for(const limit of [0,1.5])assert.throws(()=>admission(limit));
        const permit=admission(1);
        const seen:number[]=[];
        const results=await Promise.allSettled([1,2,3].map(i=>permit(async()=>{seen.push(i);if(i===2)throw Error('test');return i;})));
        assert.deepEqual(seen,[1,2,3]);
        assert.equal(results[1].status,'rejected');
        for(const generateBatchIds of [async()=>({}),async()=>{throw Error('offline');}])
            await assert.rejects(idWindow({generateBatchIds} as any,'x')());
        let next=0;
        const allocate=idWindow({generateBatchIds:async(_key:string,{count}:any)=>({ids:Array.from({length:count},()=>next++)})} as any,'x');
        assert.deepEqual(await Promise.all([allocate(),allocate(),allocate()]),[0,1,2]);
        const old=snapshotLookup(async()=>null,()=>false,1);
        assert.equal((await old.get(1)).source,'load');
    });
    it('uses one lease, invalidates targeted reads and preserves unrelated hits',async()=>{
        const world=await createTestWorld();
        try{
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const controller=await db.controller('ENTITIES');
                assert.equal(db.cacheReport().generation,0);
                assert.throws(()=>controller.lookupById('snapshot'));
                const composite=await db.controller('VISIBILITY');
                assert.throws(()=>composite.lookupById('cached'));
                for(const ID of [10n,10,'10'])assert.equal(await composite.findById({ID,X:0,Y:0,Z:0}),null);
                await assert.rejects(composite.findById({ID:2**53,X:0,Y:0,Z:0}));
                const text=await db.controller('ID_GEN_TABLE');
                assert.throws(()=>text.lookupById('cached'));
                assert.equal((await controller.lookupById('fresh').get(404)).row,null);
                const lookup=db.lookup('ENTITIES',['UID'],'cached');
                const byId=controller.lookupById('cached');
                const other=db.lookup('FLEETS',['NAME'],'cached');
                for(const invalid of ['snapshot','bad'] as const)assert.throws(()=>db.lookup('ENTITIES',['UID'],invalid as any));
                const statsController=await db.controller('NPC_STATS');
                assert.throws(()=>statsController.lookupById('cached'));
                assert.equal((await byId.get(10n)).row!.UID,'fixture-flagship');
                assert.equal((await controller.lookupById('fresh').get(404)).source,'fresh');
                await assert.rejects(controller.findById(2**53));
                assert.equal((await lookup.get(10)).source,'load');
                assert.equal((await lookup.get(10)).source,'hit');
                assert.equal((await lookup.get(404)).row,null);
                assert.equal((await lookup.get(404)).source,'load');
                assert.equal((await db.lookup('ENTITIES',['ID'],'fresh').get(10)).source,'fresh');
                await other.get(1);
                const q=(sql:string)=>db.queries.executeQuery(sql);
                const fleet='SELECT NAME FROM FLEETS WHERE ID=1';
                const entity='SELECT UID FROM ENTITIES WHERE ID=10';
                await q(fleet);await q(entity);
                await db.atomic(async tx=>{
                    const records=tx.controller('ENTITIES');
                    const key={ID:'10'};
                    assert.deepEqual(await records.update([{key,values:{NAME:'a'}},{key,values:{NAME:'b'}},{key,values:{UID:'updated'}}]),[1,1,1]);
                    assert.deepEqual(await records.select(['UID'],{where:key}),[{UID:'updated'}]);
                });
                assert.equal((await lookup.get(10)).row!.UID,'updated');
                assert.equal((await byId.get(10)).row!.UID,'updated');
                assert.equal((await other.get(1)).source,'hit');
                assert.equal((await q(fleet)).metadata.fromCache,true);
                assert.deepEqual((await q(entity)).rows,[['updated']]);
                await assert.rejects(db.atomic(async tx=>{
                    const fleets=tx.controller('FLEETS');
                    await fleets.insert(['ID','FLAGSHIP_ID'],[{ID:'42',FLAGSHIP_ID:'10'}],['FLAGSHIP_ID']);
                    assert.equal(await fleets.delete({ID:'42'}),1);
                    await fleets.insert(['ID','FLAGSHIP_ID'],[{ID:'43',FLAGSHIP_ID:'10'}]);
                    throw Error('rollback');
                }),/rollback/);
                assert.equal((await db.count('FLEETS')),'1');
                assert.equal((await other.get(1)).source,'hit');
                await db.queries.executeParameterizedQuery("UPDATE ENTITIES SET UID=? WHERE ID=?",['new',10]);
                assert.equal((await lookup.get(10)).row!.UID,'new');
                await db.schemaSnapshot({cache:true});
                await db.manager.getModule<any>('TransactionManager').executeTransaction((tx:any)=>tx.execute('ALTER TABLE CUSTOM_EXTENSION ADD FLAG INTEGER'));
                assert.ok((await db.schemaSnapshot({cache:true})).columns.some(c=>c.column==='FLAG'));
                db.invalidate(['ENTITIES']);
                assert.equal((await lookup.get(10)).source,'load');
                db.invalidate();
                assert.equal((await other.get(1)).source,'load');
                assert.ok(lookup.stats().clears>0);
                assert.ok(db.cacheReport().generation>0);
                assert.ok(db.cacheReport().queries.hits>0);
                assert.ok(!JSON.stringify(db.cacheReport()).includes('ENTITIES'));
            });
            await withDatabase(world.config,async db=>{
                const snapshot=db.lookup('ENTITIES',['UID'],'snapshot');
                await snapshot.get(404);
                assert.equal((await snapshot.get(404)).source,'hit');
                db.invalidate(['ENTITIES']);
                assert.equal((await snapshot.get(404)).source,'load');
                const c=await db.controller('ENTITIES');
                assert.equal((await c.lookupById('snapshot').get('9007199254740993')).row!.UID,'fixture-escort');
            });
        }finally{await world.close();}
    });
    it('covers nullable and sentinel relations, original indexes and bounded updates',async()=>{
        let calls=0;
        const tx:any={query:async(_:string,ids:string[])=>{calls++;return ids.filter(id=>id!=='999').map(id=>[id]);},
            executeWriteBatch:async({parameterSets}:any)=>parameterSets.map(()=>-2)};
        const fleets=boundTable('FLEETS',tx,null as any,()=>{});
        const data=Array.from({length:102},(_,i)=>({ID:String(i),FLAGSHIP_ID:String(Math.max(1,i)),PARENT_FLEET:i%2?null:'-1'}));
        await fleets.insert(['ID','FLAGSHIP_ID','PARENT_FLEET'],data as any,['FLAGSHIP_ID','PARENT_FLEET']);
        assert.equal(calls,2);
        await assert.rejects(fleets.insert(['NAME'],[{NAME:'a'}],['NAME']),/relationship/);
        await assert.rejects(fleets.insert(['FLAGSHIP_ID'],[{FLAGSHIP_ID:'10'},{FLAGSHIP_ID:'999'}],['FLAGSHIP_ID']),/index 1/);
        for(const key of [{}, {BAD:1}])await assert.rejects(fleets.delete(key as any));
        const key={ID:'1'};
        for(const values of [{},{ID:'42'},{BAD:1},{NAME:undefined}])await assert.rejects(fleets.update([{key,values:values as any}]));
        const changes=Array.from({length:1001},()=>({key,values:{NAME:null,COMMAND:Buffer.of(1)} as any}));
        assert.deepEqual(await fleets.update(changes),changes.map(()=>null));
        tx.executeWriteBatch=async()=>{throw Error('test');};
        await assert.rejects(fleets.update(changes),e=>(e as any).start===0&&(e as any).end===1000);
    });
});

describe('Portable diagnostics and structural review',()=>{
    it('never sends raw objects to the formatter or logger',()=>{
        const source={code:'E_FORMAT',offset:7,player:'private',query:'SELECT private',path:'/private',payload:Buffer.of(42),toJSON(){throw Error();}};
        const lines:string[]=[];
        const result=shareReport([source,{code:'private',offset:-1}],s=>lines.push(s));
        assert.deepEqual(result,[{code:'E_FORMAT',offset:7},{code:'UNKNOWN'}]);
        assert.deepEqual(lines,[JSON.stringify(result)]);
        assert.deepEqual(shareReport([]),[]);
    });
    it('distinguishes narrowing and widening',()=>{
        const snapshot=(column:any)=>({version:1,keys:[],indexes:[],columns:column?[{table:'T',column:'C',type:'INTEGER',length:null,precision:null,scale:null,...column}]:[]}) as any;
        for(const [prior,next,risk] of [
            [{},null,true],[{}, {},false],[{}, {type:'BIGINT'},false],[{}, {type:'SMALLINT'},true],
            [{type:'OTHER'},{},true],[{nullable:true},{nullable:false},true],[{length:'6'},{length:'3'},true],
            [{precision:'4',scale:'2'},{precision:'4',scale:'1'},true],
            [{precision:'4',scale:'2'},{precision:'4',scale:'3'},true],
            [{precision:'4',scale:'2'},{precision:'5',scale:'3'},false],
            [{precision:'4'}, {},false],[{length:'4'}, {},false]
        ])assert.equal(assessSchema(snapshot(prior),snapshot(next)).narrowing.length,Number(risk));
    });
    it('bounds time to the next health check',()=>{
        for(const args of [[1.1,0,1,1,0],[1,-1,1,1,0],[1,1,1,1,0],[1,0,2,1,0],[1,0,1,1,-1],[1,0,1,1,2]])
            assert.throws(()=>probeDue(...args as [number,number,number,number,number]));
        assert.equal(probeDue(3,2,3,6,0),false);
        assert.equal(probeDue(4,2,3,6,0),true);
        assert.equal(probeDue(8,2,3,6,3),false);
        assert.equal(probeDue(9,2,3,6,3),true);
    });
});
