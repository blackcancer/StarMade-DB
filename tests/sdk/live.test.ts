import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, rename, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {watchLiveWorld, watchServerEvents, readLiveWorld, type LiveEvent, type ChangeSubscription} from '../../src/sdk/index.js';

describe('StarLoader world tracking',function(){
    let root:string,file:string,sub:ChangeSubscription|undefined;
    const entity={kind:'entity',id:'9007199254740993',sector:[1,2,-3],position:[1.5,2,3],faction:7,status:{blocks:20,overheating:false},runtimeId:6,entityType:5,uid:'ENTITY_SHIP_é',docked:false};
    const fleet={kind:'fleet',id:'9',command:null,members:[entity.id],target:null};
    const rows=[entity,fleet,{kind:'player',id:'3',ping:55,credits:'9007199254740994',health:80,kills:2,deaths:3,sector:entity.sector,faction:7},
        {kind:'sector',id:'4',sector:entity.sector,active:true,protection:2},
        {kind:'faction',id:'7',open:true,npc:false,sector:entity.sector,memberCount:4,homeId:'42'}];
    const events:LiveEvent[]=[];
    const options=()=>({starmadeDir:root,worldName:'demo',intervalMs:20});
    const frame=(seq=1,data:unknown[]=rows)=>({version:1,world:'demo',epoch:'e',seq,at:Date.now(),state:'ready',rows:data,events:[]});
    async function put(value:unknown){
        await writeFile(file+'.tmp',JSON.stringify(value));
        await rename(file+'.tmp',file);
    }
    async function event(){
        for(let i=0;i<100&&!events.length;i++)await delay(20);
        assert.ok(events.length,'missing live event');
        return events.shift()!;
    }
    beforeEach(async()=>{
        root=await mkdtemp(join(tmpdir(),'live-db-'));
        const dir=join(root,'moddata','StarMadeDB');
        await mkdir(dir,{recursive:true});
        file=join(dir,'world.json');
        events.length=0;
    });
    afterEach(async()=>{
        sub?.close();
        await sub?.done;
        await rm(root,{recursive:true,force:true});
    });
    it('tracks carrier changes, exit, unavailable range, gaps and recovery across companion versions',async()=>{
        const player=(carrier:unknown)=>({...rows[2],carrier});
        const pilot={id:entity.id,sectors:27};
        for(const invalid of [false,{}, {...pilot,id:3},{...pilot,id:'-1'},{...pilot,id:'01'},
            {...pilot,id:'9223372036854775808'},...[-1,0.5,'0',2147483648,undefined].map(sectors=>({...pilot,sectors}))]){
            await put(frame(1,[player(invalid)]));
            await assert.rejects(readLiveWorld(options()),/Invalid/);
        }
        await put(frame(1,[rows[2]]));
        sub=await watchLiveWorld(options(),e=>{events.push(e);});
        assert.equal((await event()).type,'snapshot');
        let seq=1,before=rows[2];
        for(const carrier of [pilot,{id:'0',sectors:0},{id:'0',sectors:null},null]){
            const after=player(carrier);
            await put(frame(++seq,[after]));
            assert.deepEqual((await event() as any).changes,[{type:'update',before,after}]);
            before=after;
        }
        await put(frame(++seq,[player({id:'3'})]));
        assert.equal((await event()).type,'gap');
        await put(frame(++seq,[player(pilot)]));
        const recovered=await event();
        assert.equal(recovered.type,'snapshot');
        assert.deepEqual(recovered.rows,[player(pilot)]);
        const row=recovered.rows[0];
        assert.equal(row.kind,'player');
        assert.equal(row.carrier?.sectors,27);
    });
    it('tracks independent ship effects without a fleet and rejects malformed telemetry',async()=>{
        const active={jam:true,cloak:false,remainingMs:1000,inherited:true,sourceEntityId:'9007199254740994'};
        const ship=(stealth:unknown)=>({...entity,status:{...entity.status,stealth}});
        const unknown={jam:null,cloak:null,remainingMs:null,inherited:null,sourceEntityId:null};
        for(const invalid of [null,{}, {...active,jam:0},{...active,cloak:'false'},{...active,inherited:1},
            {...active,remainingMs:-1},{...active,remainingMs:1.5},{...active,sourceEntityId:3}]){
            await put(frame(1,[ship(invalid)]));
            await assert.rejects(readLiveWorld(options()),/Invalid/);
        }
        await put(frame(1,[ship(active)]));
        const first=(await readLiveWorld(options())).rows[0];
        assert.equal(first.kind,'entity');
        assert.deepEqual(first.status.stealth,active);
        sub=await watchLiveWorld(options(),e=>{events.push(e);});
        assert.equal((await event()).type,'snapshot');
        const switched={...active,jam:false,cloak:true,inherited:false,sourceEntityId:entity.id};
        await put(frame(2,[ship(switched)]));
        assert.deepEqual((await event() as any).changes,[{type:'update',before:ship(active),after:ship(switched)}]);
        await put(frame(3,[ship(unknown)]));
        assert.deepEqual((await event() as any).changes,[{type:'update',before:ship(switched),after:ship(unknown)}]);
    });
    it('serves complete state, exact IDs, filters and movement with old and new positions',async()=>{
        await put(frame());
        const snapshot=await readLiveWorld(options());
        assert.deepEqual(snapshot.rows,rows);
        const filter={...options(),kinds:['entity'] as const,ids:[entity.id],sector:entity.sector as [number,number,number]};
        assert.deepEqual((await readLiveWorld(filter)).rows,[entity]);
        sub=await watchLiveWorld(filter,async e=>{events.push(e);await delay(30);});
        assert.equal((await event()).type,'snapshot');
        await delay(65);
        assert.deepEqual(events,[]);
        const moved={...entity,position:[9,8,7],faction:8};
        await put(frame(2,[moved]));
        const changed=await event();
        assert.equal(changed.type,'delta');
        assert.deepEqual(changed.changes,[{type:'update',before:entity,after:moved}]);
        await put(frame(3,[{...entity,sector:[4,5,6]}]));
        assert.deepEqual((await event() as any).changes,[{type:'leave',before:moved}]);
        await put(frame(4,[entity]));
        assert.deepEqual((await event() as any).changes,[{type:'enter',after:entity}]);
        await put(frame(5,[entity,fleet]));
        await delay(85);
        assert.deepEqual(events,[]);
        sub.close();
        await sub.done;
    });
    it('recovers after missing or stale input, sequence gaps and restarts',async()=>{
        sub=await watchLiveWorld(options(),e=>{events.push(e);});
        assert.equal((await event()).type,'gap');
        await delay(60);
        assert.deepEqual(events,[]);
        await put(frame());
        assert.equal((await event()).type,'snapshot');
        await put(frame(3,[]));
        assert.deepEqual((await event() as any).rows,[]);
        await put({...frame(),epoch:'new'});
        assert.equal((await event()).type,'snapshot');
        await put({...frame(2),at:1});
        assert.equal((await event()).type,'gap');
        await put(frame(4));
        assert.equal((await event()).type,'snapshot');
    });
    it('replays exact callbacks, checkpoints filtered topics and resets across lost history',async()=>{
        const activity=(id:number,topic='trade.buy')=>({topic,id,at:Date.now(),fields:{buyerId:entity.id}});
        const window=(...ids:number[])=>({...frame(),events:ids.map(id=>activity(id))});
        const start=async(after?:any)=>{
            sub=await watchServerEvents({...options(),after,topics:['trade.buy']},e=>{events.push(e as any);});
        };
        await put(frame());
        await start();
        const first=await event() as any;
        assert.equal(first.cursor.id,0);
        await delay(50);
        assert.equal(events.length,0);
        await put({...frame(),events:[activity(1,'inventory.pickup'),activity(2)]});
        const second=await event() as any;
        assert.equal(second.cursor.id,2);
        assert.deepEqual(second.events.map((e:any)=>e.id),[2]);
        sub!.close();
        await sub!.done;
        await put(window(1,2,3));
        await start(second.cursor);
        assert.deepEqual((await event() as any).events.map((e:any)=>e.id),[3]);
        await put(window(1,2,3));
        await delay(80);
        assert.equal(events.length,0);
        await rm(file);
        assert.equal((await event()).type,'gap');
        await put(window(5,6));
        assert.equal((await event()).type,'reset');
        await put(window(1));
        assert.equal((await event()).type,'reset');
        await put({...window(1),epoch:'other'});
        assert.equal((await event()).type,'reset');
        sub!.close();
        await sub!.done;
        sub=await watchServerEvents(options(),e=>{events.push(e as any);});
        assert.equal((await event() as any).events.length,1);
    });
    it('rejects invalid configurations and unsupported, ambiguous or stale frames',async()=>{
        for(const value of [0,20.5,5001]){
            await assert.rejects(watchServerEvents({...options(),intervalMs:value},()=>{}));
            await assert.rejects(watchLiveWorld({...options(),intervalMs:value},()=>{}));
        }
        await assert.rejects(watchServerEvents({...options(),after:{world:'wrong',epoch:'e',id:1}},()=>{}));
        await assert.rejects(watchServerEvents({...options(),after:{world:'demo',epoch:'e',id:-1}},()=>{}));
        for(const bad of [{staleMs:-1},{worldName:''},{starmadeDir:''},{kinds:['bad']},{ids:['01']},{sector:[2,3]}])
            await assert.rejects(readLiveWorld({...options(),...bad} as any));
        for(const value of [null,{}, {...frame(),state:'stopped'}, {...frame(),world:'other'}, {...frame(),seq:0},
            {...frame(),epoch:''}, {...frame(),events:[{id:1,at:1,topic:'bad',fields:{}}]},
            {...frame(),events:[{id:1,at:1,topic:'world.save',fields:{phase:5}}]},
            frame(1,[entity,entity]),frame(1,[{...entity,sector:null}]),frame(1,[{...entity,id:3}]),
            frame(1,[{...entity,kind:'unknown'}]),frame(1,[{...fleet,members:[2]}])]){
            await put(value);
            await assert.rejects(readLiveWorld(options()));
        }
        await writeFile(file,'{');
        await assert.rejects(readLiveWorld(options()),/Malformed/);
        await rm(file);
        await symlink('missing',file);
        await assert.rejects(readLiveWorld(options()));
    });
    it('handles selected fleet targets and isolates mutations of listener payloads',async()=>{
        const target={...fleet,target:entity.sector};
        await put(frame(1,[target,entity]));
        assert.deepEqual((await readLiveWorld({...options(),ids:['9'],sector:[1,2,-3]})).rows,[target]);
        await put(frame(1,[fleet]));
        assert.deepEqual((await readLiveWorld({...options(),sector:[1,2,-3]})).rows,[]);
        sub=await watchLiveWorld({starmadeDir:root,worldName:'demo'},e=>{
            if(e.type==='snapshot')(e.rows[0] as any).id='modified';
            events.push(e);
        });
        await event();
        await put(frame(2,[target]));
        assert.deepEqual((await event() as any).changes,[{type:'update',before:fleet,after:target}]);
    });

    it('reports non-spatial changes without conflating them with motion',async()=>{
        await put(frame());
        sub=await watchLiveWorld(options(),e=>{events.push(e);});
        await event();
        const changed=[{...entity,status:{blocks:17,overheating:true,hp:'71',maxHp:'300'}},
            {...fleet,command:'IDLE',members:['1']},{...rows[2],health:50,credits:'15',deaths:4},
            {...rows[3],protection:9},{...rows[4],open:false,memberCount:7}];
        await put(frame(2,changed));
        const batch=await event();
        assert.equal(batch.type,'delta');
        assert.deepEqual(batch.changes,changed.map((after,i)=>({type:'update',before:rows[i],after})));
        await put(frame(3,[{...entity,status:{blocks:22,overheating:true,hp:'42'}}]));
        assert.equal((await event()).type,'gap');
    });
    it('reports incomplete retention on first attach and checks topic types',async()=>{
        await put({...frame(),events:[{id:20,at:1,topic:'extension.future',fields:{a:'1'}}]});
        await assert.rejects(watchServerEvents({...options(),topics:[12] as any},()=>{}));
        sub=await watchServerEvents({starmadeDir:root,worldName:'demo'},e=>{events.push(e as any);});
        assert.equal((await event()).type,'reset');
    });
    it('tracks runtime health, access, role masks and multi-stack inventory without movement',async()=>{
        const server={kind:'server',id:'0',heapUsed:125,heapCommitted:256,heapMax:512,uptimeMs:42,sampleIntervalMs:970,shutdownSeconds:-1};
        const access={admin:true,creative:false,godMode:false,rank:3,permissions:'9007199254740995'};
        const player={...rows[2],access,inventory:{'42':'200','55':'4'}};
        const faction={...rows[4],roles:['1','9007199254740993']};
        await put(frame(1,[server,player,faction]));
        assert.deepEqual((await readLiveWorld({...options(),kinds:['server']})).rows,[server]);
        assert.deepEqual((await readLiveWorld({...options(),sector:[1,2,-3]})).rows,[player,faction]);
        sub=await watchLiveWorld(options(),e=>{events.push(e);});
        await event();
        const updated=[{...server,heapUsed:190},{...player,access:{...access,admin:false},inventory:{'42':'2'}},{...faction,roles:['2']}];
        await put(frame(2,updated));
        const batch=await event();
        assert.equal(batch.type,'delta');
        assert.deepEqual(batch.changes,updated.map((after,i)=>({type:'update',before:[server,player,faction][i],after})));
        for(const row of [{...server,id:'7'},{...server,heapUsed:-1},{...server,shutdownSeconds:0.1},
            {...player,access:null},{...player,access:{...access,rank:'1'}},{...player,access:{...access,permissions:2}},
            {...player,inventory:null},{...player,inventory:[]},{...player,inventory:{bad:'0'}},{...player,inventory:{1:42}},
            {...faction,roles:{}},{...faction,roles:[1]}]){
            await put(frame(3,[row]));
            await assert.rejects(readLiveWorld(options()));
        }
    });
});

describe('StarLoader archive reader',()=>{
    it('replays exact batches in numeric order and reports a hole across a restart',async()=>{
        const {replayServerEvents}=await import('../../src/sdk/LiveWorld.js');
        const root=await mkdtemp(join(tmpdir(),'replay-'));
        const dir=join(root,'moddata','StarMadeDB');
        const epoch='12345678-abcd-4567-8123-123456789abc';
        const options={starmadeDir:root,worldName:'demo',epoch};
        const entry=(id:number)=>({id,at:1,topic:'block.add',fields:{index:'9007199254740995'}});
        const save=async(end:number,ids:number[],dropped=0,overrides={})=>writeFile(join(dir,'events-'+epoch+'-'+end+'.json'),
            JSON.stringify({version:1,world:'demo',epoch,end,dropped,events:ids.map(entry),...overrides}));
        const collect=async(after=0)=>{
            const result=[];
            for await(const batch of replayServerEvents({...options,after})) result.push(batch);
            return result;
        };
        try{
            await mkdir(dir,{recursive:true});
            assert.deepEqual(await collect(),[]);
            await save(10,[9,10],6);
            await save(2,[1,2]);
            await save(11,[11]);
            await writeFile(join(dir,'events-other-1.json'),'invalid');
            await writeFile(join(dir,'events-'+epoch+'-bad.json'),'invalid');
            assert.deepEqual(await collect(1),[
                {events:[entry(2)],missing:0,dropped:0,end:2},
                {events:[entry(9),entry(10)],missing:6,dropped:6,end:10},
                {events:[entry(11)],missing:0,dropped:0,end:11}
            ]);
            assert.equal((await collect(2))[0].missing,6);
            assert.deepEqual(await collect(11),[]);
            for await(const batch of replayServerEvents(options)) { assert.equal(batch.events.length,2); break; }
            await assert.rejects(collect(-1));
            for(const bad of [{world:'other'},{epoch:'wrong'},{version:2},{end:3},{dropped:-1},{events:[]},{events:[entry(1)]},
                {events:[entry(1),entry(3),entry(2)]},{events:[{...entry(2),fields:{n:2}}]}]){
                await save(2,[1,2],0,bad);
                await assert.rejects(collect());
            }
            await writeFile(join(dir,'events-'+epoch+'-2.json'),'{');
            await assert.rejects(collect(),/Malformed/);
            await save(2,[1,2]);
            await save(11,[10,11]);
            await assert.rejects(collect());
        }finally{await rm(root,{recursive:true,force:true});}
    });
});
