import assert from 'node:assert/strict';
import { StarMadeDB, createTestWorld, withDatabase } from '../../src/core/index.js';

describe('SDK bounded reads', function () {
    this.timeout(30000);
    it('combines catalog totals, cardinality checks and viewport limits', async () => {
        const world = await createTestWorld();
        try {
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const fleet=await db.fleetSummary([1,1,77],{perFleet:1,total:2});
                assert.equal(fleet[0]?.fleet.ID,'1');
                assert.equal(fleet[0]?.members.length,1);
                assert.equal(fleet[0]?.members[0].entity?.UID,'fixture-flagship');
                assert.equal(fleet[0]?.partial,true);
                assert.equal(fleet[2],null);
                assert.notEqual(fleet[0]?.members,fleet[1]?.members);
                assert.deepEqual(await db.fleetSummary([77]),[null]);
                assert.equal((await db.fleetSummary([1]))[0]?.partial,false);
                assert.equal((await db.fleetSummary([1],{total:1}))[0]?.partial,true);
                await assert.rejects(()=>db.fleetSummary([1],{total:-1}));
                for(let id=2;id<=18;id++) await db.queries.executeParameterizedQuery(
                    'INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,OWNER) VALUES (?,?,?,?)',[id,10,'empty','owner']);
                await db.queries.executeParameterizedQuery(
                    'INSERT INTO FLEET_MEMBERS (ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) VALUES (?,?,?,0,0,1)',[999,2,10]);
                const pre=await db.fleetSummary([1,2],{total:2});
                assert.equal(pre[0]?.partial,false);
                assert.equal(pre[1]?.partial,true);
                const sorted=await db.fleetSummary([2,1],{total:1});
                assert.equal(sorted[0]?.partial,true);
                const cards=await db.fleetSummary(Array.from({length:18},(_,i)=>i+1),{total:1});
                assert.equal(cards[1]?.members.length,0);
                assert.equal(cards[17]?.partial,true);
                const usage = await db.binaryUsage('FLEETS.COMMAND');
                assert.deepEqual(usage,{rows:'18',populated:'0',bytes:'0',largest:'0'});
                const plan = StarMadeDB.describeSelect('ENTITIES',['ID','UID'],{where:{UID:'private'},orderBy:'ID',limit:7});
                assert.equal(plan.sql,'SELECT ID, UID FROM ENTITIES WHERE UID = ? ORDER BY ID ASC LIMIT ?');
                assert.deepEqual(plan.parameterTypes,['string','number']);
                assert.equal(plan.limit,7);
                assert.ok(!JSON.stringify(plan).includes('private'));
                const tuples = await db.selectTuples('ENTITIES',['ID','UID'],{orderBy:'ID'});
                assert.deepEqual(tuples.columns,['ID','UID']);
                assert.equal(tuples.rows[1][0],'9007199254740993');
                assert.equal(tuples.rows[0][1],'fixture-flagship');
                await db.queries.executeParameterizedQuery("INSERT INTO SECTORS (ID,X,Y,Z) VALUES (99,9,9,9)",[]);
                assert.deepEqual(await db.groupBy("SECTORS","X",{total:{sum:"TYPE"}}),[{key:9,total:null}]);
                const grouped = await db.groupBy('FLEET_MEMBERS','FLEET_ID',{members:'count',idx:{sum:'LIST_INDEX'}});
                assert.deepEqual(grouped,[{key:'1',members:'2',idx:'1'},{key:'2',members:'1',idx:'0'}]);
                await assert.rejects(()=>db.groupBy('ENTITIES','NAME',{key:'count'}));
                await assert.rejects(()=>db.groupBy('ENTITIES','NAME',{}));
                await assert.rejects(()=>db.groupBy('ENTITIES','NAME',{total:{sum:'UID'}}));
                await assert.rejects(()=>db.groupBy('ENTITIES','NAME',{'bad name':'count'}));
                const meta = await db.trace(()=>db.catalog(),1);
                assert.ok(!meta.value.some(t=>String(t.name)==='CUSTOM_EXTENSION'));
                const entity = meta.value.find(t=>t.name==='ENTITIES')!;
                assert.equal(entity.total, undefined);
                assert.deepEqual(entity.columns.slice(0,2).map(c=>c.name),['ID','UID']);
                assert.equal(entity.columns[0].nullable,false);
                assert.ok(entity.columns.some(c=>c.nullable));
                const full = await db.trace(()=>db.catalog({totals:true}),2);
                assert.equal(full.value.find(t=>t.name==='NPC_STATS')!.total,'0');
                assert.equal(full.value.find(t=>t.name==='ENTITIES')!.total,'2');
                const id = {column:'ID',op:'eq',value:'10'} as const;
                assert.equal(await db.count('ENTITIES'),'2');
                assert.equal(await db.count('ENTITIES',id),'1');
                assert.equal(await db.exists('ENTITIES',id),true);
                assert.equal(await db.exists('NPC_STATS'),false);
                assert.deepEqual(await db.one('ENTITIES',['UID'],id),{UID:'fixture-flagship'});
                assert.equal(await db.scalar('ENTITIES','UID',id),'fixture-flagship');
                assert.equal(await db.maybeOne('NPC_STATS',['ID']),null);
                await assert.rejects(()=>db.one('NPC_STATS',['ID']),/No row/);
                await assert.rejects(()=>db.maybeOne('ENTITIES',['ID']),/Multiple/);
                for (const x of [-3,-2,0,1]) {
                    await db.queries.executeParameterizedQuery('INSERT INTO SECTORS (ID,X,Y,Z) VALUES (?,?,0,0)',[x+4,x]);
                }
                const box = {x:-1,y:0,z:0,radius:1};
                const scan = await db.trace(()=>db.viewport(box,{entities:1,sectors:2}),2);
                assert.equal(scan.queries,2);
                assert.equal(scan.value.entities.hasMore,true);
                assert.equal(scan.value.sectors.hasMore,false);
                assert.deepEqual(scan.value.sectors.rows.map(r=>r.X),[-2,0]);
                assert.equal((await db.viewport(box)).entities.rows.length,2);
                await assert.rejects(()=>db.viewport({...box,x:0.5}));
                await assert.rejects(()=>db.viewport({...box,x:2147483647}));
                for (const radius of [0,1.5,Number.MAX_SAFE_INTEGER]) await assert.rejects(()=>db.viewport({...box,radius}));
            });
        } finally { await world.close(); }
    });
});

it('describes a default projection without connecting',()=>{
    assert.equal(StarMadeDB.describeSelect('FLEETS',['ID']).limit,100);
});
