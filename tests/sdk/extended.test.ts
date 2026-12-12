import assert from 'node:assert/strict';
import * as sdk from '../../src/core/index.js';
import {decodeRowBatch} from '../../src/core/modules/connection/JDBCRowBatch.js';
import {EntitiesModel} from '../../src/tables/entities/EntitiesModel.js';

describe('Extended SDK contracts',function(){
    this.timeout(60000);
    it('keeps signed model keys exact and rejects corrupt transport',()=>{
        const model=new EntitiesModel({ID:9223372036854775807n,UID:'fixture'});
        assert.equal(JSON.parse(JSON.stringify(model.toExactJSON())).ID,'9223372036854775807');
        assert.equal(new EntitiesModel({ID:'-9223372036854775808'}).toExactJSON().ID,'-9223372036854775808');
        assert.throws(()=>new EntitiesModel({ID:2**53}).toExactJSON());
        const frame=Buffer.from('SMR1s\0\0\0\0').toString('base64');
        assert.deepEqual(decodeRowBatch(frame,'s',1),[]);
        for(const [data,type,n] of [[frame+'!', 's',1],[frame,'s',0],[frame,'?',1],[frame,'',1],['!!!!','s',1],
            ['A'.repeat(22369628),'s',1]] as const)assert.throws(()=>decodeRowBatch(data,type,n));
    });
    it('bounds displayed hex independently of difference count',()=>{
        const a=Buffer.from([1,2,3,4,5]), b=Buffer.from([0,2,0,4,0,6]);
        assert.deepEqual(sdk.diffByteWindows(a,b,2,2),{changedBytes:4,truncated:true,
            windows:[{start:0,end:1,before:'01',after:'00'},{start:2,end:3,before:'03',after:'00'}]});
        assert.equal(sdk.diffByteWindows(a,b).truncated,false);
        assert.equal(sdk.diffByteWindows(a,b,1).windows.length,1);
        assert.equal(sdk.diffByteWindows(a,b,0).windows.length,0);
        assert.equal(sdk.diffByteWindows(a,b,10,0).truncated,true);
        assert.equal(sdk.diffByteWindows(Buffer.alloc(100000),Buffer.alloc(100000,1)).windows[0].before.length,512);
        for(const size of [-1,1.1,65537])assert.throws(()=>sdk.diffByteWindows(a,b,size));
    });
    it('preserves order, hidden keys, missing matches, duplicates and per-parent budgets',async()=>{
        const world=await sdk.createTestWorld();
        try{
            await world.seedFleet();
            await sdk.withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const q=(sql:string)=>db.manager.getModule<any>('TransactionManager').executeTransaction((tx:any)=>tx.execute(sql,[]));
                await q("INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,OWNER) VALUES (2,10,'Second','owner'),(3,10,'Empty','owner')");
                await q("INSERT INTO ENTITIES VALUES (444,'more',0,0,0,5,'more',0)");
                await q('INSERT INTO FLEET_MEMBERS (ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) VALUES (333,2,10,2,0,1),(444,1,444,3,0,1)');
                const fields={fleet:['NAME'],member:['LIST_INDEX'],entity:['UID']} as const;
                const cards=await db.fleetProjection([1,2,1,404,3],fields,{total:2});
                assert.deepEqual(cards[0],{fleet:{NAME:'Fixture Fleet'},members:[{member:{LIST_INDEX:0},entity:{UID:'fixture-flagship'}}],partial:true});
                assert.deepEqual(cards[1],{fleet:{NAME:'Second'},members:[{member:{LIST_INDEX:2},entity:{UID:'fixture-flagship'}}],partial:false});
                assert.deepEqual(cards[2],cards[0]);assert.notEqual(cards[2],cards[0]);
                assert.equal(cards[3],null);
                assert.deepEqual(cards[4]?.members,[]);
                const complete=await db.fleetProjection([1,2,3],fields);
                assert.equal(complete[0]?.members.length,3);
                assert.equal(complete[0]?.partial,false);
                assert.equal(complete[2]?.partial,false);
                assert.equal((await db.fleetProjection([1,2],fields,{total:1}))[1]?.partial,true);
                assert.equal((await db.fleetProjection([1],fields,{perFleet:2}))[0]?.partial,true);
                assert.deepEqual(await db.fleetProjection([999],fields),[null]);
                await assert.rejects(db.fleetProjection([1],{...fields,member:[]}));
                await q("INSERT INTO PLAYERS VALUES (999,'Fixture Player','X',0,0)");
                const names=await db.resolvePlayers(['Fixture Player','fixture player','X','X']);
                assert.deepEqual(names.map(n=>n.status),['ambiguous','missing','unique','unique']);
                assert.notEqual(names[2].matches,names[3].matches);
                await q('CREATE MEMORY TABLE FTL(ID BIGINT PRIMARY KEY,FROM_X INT,FROM_Y INT,FROM_Z INT,TO_X INT,TO_Y INT,TO_Z INT,TYPE INT)');
                await q('INSERT INTO FTL VALUES (1,0,0,0,1,1,1,2),(2,0,0,0,0,0,0,3)');
                const a={x:0,y:0,z:0},b={x:1,y:1,z:1};
                const routes=await db.adjacency([a,b,a]);
                assert.deepEqual(routes.map(r=>[r.outgoing.map(x=>x.ID),r.incoming.map(x=>x.TYPE)]),[[['1','2'],[3]],[[],[2]],[['1','2'],[3]]]);
                assert.deepEqual(await db.adjacency([]),[]);
                await q('CREATE MEMORY TABLE EFFECTS(ID BIGINT PRIMARY KEY,ENTITY_ID BIGINT,TYPE INTEGER,EFFECT_UID VARCHAR(64))');
                await q("INSERT INTO EFFECTS VALUES (1,10,5,'SPEED_BOOST'),(2,10,5,'SPEED_BOOST'),(3,10,3,NULL),(4,10,1,'JAMMING'),(5,10,4,'OTHER')");
                assert.deepEqual(await db.effectSummary([10,99,10]),[
                    {total:'5',categories:{MOVEMENT:'2',STEALTH:'1',UNKNOWN:'2'}},{total:'0',categories:{}},
                    {total:'5',categories:{MOVEMENT:'2',STEALTH:'1',UNKNOWN:'2'}}]);
                const stats=await db.trace(()=>db.statistics('EFFECTS',{rows:'count',types:{sum:'TYPE'},min:{min:'ID'},max:{max:'ID'}}),1);
                assert.deepEqual(stats.value,{rows:'5',types:'18',min:'1',max:'5'});
                assert.deepEqual(await db.statistics('SECTORS',{rows:'count',min:{min:'ID'}}),{rows:'0',min:null});
                for(const op of [{},{'invalid!':'count'},{a:{max:'NAME'}},{b:{bad:'ID'}},{a:{min:'ID',max:'X'}}])
                    await assert.rejects(db.statistics('SECTORS',op as any));
                assert.deepEqual(await db.statistics('EFFECTS',{n:'count'},{column:'TYPE',op:'eq',value:5}),{n:'2'});
                await q('ALTER TABLE CUSTOM_EXTENSION ADD FLAG INTEGER DEFAULT 42');
                await q('CREATE MEMORY TABLE TWO_KEYS (OTHER BIGINT REFERENCES ENTITIES(ID), FLAGSHIP BIGINT REFERENCES ENTITIES(ID))');
                const snapshot=await db.schemaSnapshot();
                assert.equal(snapshot.keys.filter(k=>k.table==='TWO_KEYS'&&k.target==='ENTITIES').length,2);
                assert.ok(snapshot.columns.some(c=>c.table==='CUSTOM_EXTENSION'&&c.defaultValue==='42'));
                assert.ok(snapshot.columns.some(c=>c.table==='FLEETS'&&c.column==='NAME'&&c.defaultValue===undefined));
            });
        }finally{await world.close();}
    });
});

describe('Safety boundaries',()=>{
    it('refuses malformed padding and rows outside the native byte ceiling',()=>{
        for(const frame of ['a=b=',Buffer.alloc(16777217).toString('base64')])
            assert.throws(()=>decodeRowBatch(frame,'i',1),/size/);
    });
    it('validates projections, query budgets and aliases before executing',async()=>{
        const db=Object.create(sdk.StarMadeDB.prototype);
        db.parameterized={getConfiguration:()=>({maxParametersPerQuery:1})};
        await assert.rejects(db.resolvePlayers(['one']),/budget/);
        await assert.rejects(db.effectSummary([1]),/budget/);
        await assert.rejects(db.page('ENTITIES',[]));
        await assert.rejects(db.page('ENTITIES',['ID','ID']));
        await assert.rejects(db.statistics('ENTITIES',Object.fromEntries(Array.from({length:33},(_,i)=>['a'+i,'count']))));
    });
});

describe('Administrative workflows',function(){
    this.timeout(60000);
    it('combines disposable fixtures, independent resources and resumable cleanup',async()=>{
        const world=await sdk.createTestWorld();
        try{
            const ids=await world.seedDiagnostics();
            await sdk.withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const chunked=await db.trace(()=>db.selectByIds('ENTITIES',['UID'],Array.from({length:201},(_,i)=>i)),3);
                assert.equal(chunked.queries,3);
                assert.equal(chunked.duplicates,1);
                await assert.rejects(db.trace(()=>db.selectByIds('ENTITIES',['UID'],Array.from({length:201},(_,i)=>i)),2),/budget/);
                const report=[];
                for await(const row of db.validateFields(['FLEETS.COMMAND','FLEETS.SAVED_REMOTES','FLEETS.COMMAND']))report.push(row);
                assert.deepEqual(report.map(r=>[r.field,r.invalid,r.profile]),[['FLEETS.COMMAND',1,'current'],['FLEETS.SAVED_REMOTES',0,'current']]);
                assert.equal(report[0].samples.length,1);
                await assert.rejects(db.inspectBundle(1,{maxBytes:-1}));
                await assert.rejects(db.inspectBundle(1,{maxBytes:1.5}));
                const empty=await db.inspectBundle(999,{});
                assert.equal(empty,null);
                const card=await db.inspectBundle(ids.flagship,{memberships:1});
                assert.equal(card?.memberships?.rows.length,1);
                assert.equal(card?.resource,undefined);
                const missing=await db.inspectBundle(ids.flagship,{lookup:async()=>({status:'missing'})});
                assert.equal(missing?.resource?.status,'missing');
                const broken=await db.inspectBundle(ids.flagship,{lookup:async()=>{throw Error('private file');}});
                assert.equal(broken?.resource?.status,'unreadable');
                const file=await db.inspectBundle(ids.flagship,{lookup:async()=>({status:'found',identity:'123',name:'a.ent',bytes:Buffer.of(1)})});
                assert.equal(file?.resource?.status,'found');
                assert.ok(!JSON.stringify(file).includes('"bytes"'));
                const oversized=await db.inspectBundle(ids.flagship,{maxBytes:0,lookup:async()=>({status:'found',identity:'123',name:'a.ent',bytes:Buffer.of(1)})});
                assert.equal(oversized?.resource?.status,'oversize');
                const dry=await db.cleanupVisibility(ids.player,20,{limit:1});
                assert.equal(dry.candidates,1);assert.equal(dry.applied,false);assert.ok(dry.next);
                const first=await db.cleanupVisibility(ids.player,20,{limit:1,apply:true});
                assert.equal(first.removed,1);
                const second=await db.cleanupVisibility(ids.player,20,{limit:1,after:first.next,apply:true});
                assert.equal(second.removed,1);assert.equal(second.next,undefined);
                assert.equal((await db.cleanupVisibility(ids.player,20)).candidates,0);
                assert.equal(await db.count('VISIBILITY'),'1');
                const trade=await db.tradeSummary();
                assert.deepEqual(trade.totals,{stations:'1',credits:'9007199254740993'});
                assert.equal(trade.rows[0].STATION_NAME,'Fixture Market');
                assert.equal('ITEMS' in trade.rows[0],false);
                const items=await trade.loadItems();
                assert.equal(items[0]?.inspection?.ok,false);
                const patch=await db.atomic(tx=>tx.patchFleet(1,{NAME:'Fixture Fleet',OWNER:'fixture-player'},{NAME:'Adjusted',OWNER:null}));
                assert.deepEqual(patch,{status:'updated'});
                assert.deepEqual(await db.atomic(tx=>tx.patchFleet(1,{OWNER:null},{OWNER:null})),{status:'unchanged'});
                assert.deepEqual(await db.atomic(tx=>tx.patchFleet(1,{OWNER:null},{OWNER:'new'})),{status:'updated'});
                assert.deepEqual(await db.atomic(tx=>tx.patchFleet(1,{NAME:'Adjusted ',OWNER:null},{NAME:'Oops',OWNER:'lost'})),
                    {status:'conflict',fields:['NAME','OWNER']});
                assert.deepEqual(await db.atomic(tx=>tx.patchFleet(404,{NAME:'x'},{NAME:'y'})),{status:'missing'});
                for(const bad of [{},{ID:'x'},{OWNER:'x'.repeat(129)},{NAME:1},{NAME:null,OWNER:null}])
                    await assert.rejects(db.atomic(tx=>tx.patchFleet(1,{NAME:null},bad as any)));
                await assert.rejects(db.atomic(tx=>tx.patchFleet(1,{NAME:null,OWNER:null},{NAME:null})));
                await assert.rejects(db.atomic(tx=>tx.patchFleet(1,{OWNER:null},{NAME:null})));
                assert.equal((await db.select('FLEETS',['NAME']))[0].NAME,'Adjusted');
            });
        }finally{await world.close();}
    });
});
