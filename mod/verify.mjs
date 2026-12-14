/** Check actual SDK delivery across JVM and Node process boundaries. */
import assert from 'node:assert/strict';
import {watchServerSignals} from '../dist/sdk/Changes.js';
import {readFile,writeFile} from 'node:fs/promises';
import {readLiveWorld,watchServerEvents,replayServerEvents} from '../dist/sdk/LiveWorld.js';
if(process.argv[2]==='replay'){
    const options={starmadeDir:process.cwd(),worldName:'demo',epoch:process.argv[3]};
    const topics=[],effects=[];
    for await(const batch of replayServerEvents(options)){
        assert.equal(batch.missing,0);
        assert.equal(batch.dropped,0);
        effects.push(...batch.events.filter(e=>['entity.jamming','entity.cloaking'].includes(e.topic)).map(e=>[e.topic,e.fields.active]));
        topics.push(...batch.events.map(event=>event.topic));
        assert.equal(batch.end,topics.length);
    }
    assert.deepEqual(effects,[['entity.jamming','true'],['entity.cloaking','true'],['entity.cloaking','false'],['entity.jamming','false']]);
    assert.equal(topics.length,94+4+1+1025);
    assert.equal(topics[0],'player.join');
    assert.equal(topics.at(-1),'player.death');
    process.exit(0);
}
if(process.argv[2]==='live'){
    const options={starmadeDir:process.cwd(),worldName:'demo',intervalMs:20};
    const view=await readLiveWorld(options);
    assert.deepEqual(view.rows.map(r=>r.kind),['sector','entity','player','fleet','faction','server']);
    assert.equal(view.rows[1].id,'9007199254740993');
    assert.deepEqual(view.rows[1].position,[1,2,3]);
    assert.equal(view.rows[1].status.blocks,77);
    assert.equal(view.rows[1].status.hp,"51");
    assert.equal(view.rows[2].credits,"9007199254740995");
    assert.equal(view.rows[2].deaths,3);
    assert.equal(view.rows[2].ping,42);
    assert.deepEqual(view.rows[3].members,[view.rows[1].id]);
    assert.deepEqual(view.rows[2].access,{admin:true,creative:false,godMode:false,rank:3,permissions:'9007199254740995'});
    assert.deepEqual(view.rows[2].inventory,{'42':'400','55':'4'});
    assert.deepEqual(view.rows[4].roles,['9007199254740993']);
    assert.ok(view.rows[5].heapUsed>0 && view.rows[5].uptimeMs>0);
    assert.ok(view.rows[5].sampleIntervalMs>=0);
    assert.deepEqual(view.rows[2].carrier,{id:'9007199254740993',sectors:27});
    assert.deepEqual(view.rows[1].status.stealth,{jam:true,cloak:true,remainingMs:null,inherited:false,sourceEntityId:view.rows[1].id});
    const guide=await readFile(new URL('../docs/SDK.md', import.meta.url),'utf8');
    const catalog=guide.split('### Server event catalog')[1].split('\n## ')[0];
    const expectedFields=new Map();
    for(const line of catalog.split('\n')){
        const [,topics,fields]=line.split('|');
        for(const [,topic] of (topics??'').matchAll(/`([a-z]+[.][a-zA-Z]+)`/g)){
            expectedFields.set(topic,fields.split(' (')[0].trim().split(', ').sort());
        }
    }
    const changes=await watchServerEvents(options,batch=>{
        assert.equal(batch.type,'events');
        assert.equal(batch.events.length,96);
        assert.equal(expectedFields.size,44);
        const complete=batch.events.filter(event=>!event.fields.incomplete);
        assert.deepEqual(new Set(complete.map(event=>event.topic)),new Set(expectedFields.keys()));
        for(const event of complete){
            assert.deepEqual(Object.keys(event.fields).sort(),expectedFields.get(event.topic),event.topic);
        }
        assert.equal(batch.events.filter(e=>e.topic==='block.add').length,50);
        assert.equal(batch.events.find(e=>e.topic==='block.remove').fields.index,'123');
        assert.deepEqual(batch.events.find(e=>e.topic==='factory.output').fields,
            {runtimeId:'22',inventory:'9007199254740993',item:'42',count:'27'});
        for(const topic of ['entity.jamming','entity.cloaking']){
            assert.deepEqual(batch.events.find(e=>e.topic===topic).fields,{entityId:view.rows[1].id,active:'true'});
        }
        assert.equal(batch.events[0].fields.playerId,'3');
        assert.equal(batch.events.find(e=>e.topic==='player.damage').fields.amount,'4.5');
        assert.equal(batch.events.find(e=>e.topic==='block.access').fields.visitor,'33');
        assert.equal(batch.events.find(e=>e.topic==='entity.reboot').fields.fast,'true');
        assert.deepEqual(batch.events.find(e=>e.topic==='inventory.putMeta').fields,{item:'17',slot:'3'});
        assert.ok(!JSON.stringify(batch).includes('private-design'));
        assert.deepEqual(batch.events.filter(e=>e.fields.incomplete).map(e=>e.topic),['player.death','factory.output']);
        assert.equal(batch.events.find(e=>e.topic==='entity.load').fields.entityId,view.rows[1].id);
        assert.equal(batch.events.find(e=>e.topic==='admin.lists').fields.admins,'2');
        assert.deepEqual(batch.events.find(e=>e.topic==='entity.blocks').fields,{entityId:view.rows[1].id,added:'50',removed:'1'});
        changes.close();
    });
    const timer=setTimeout(()=>process.exit(1),5000);
    await changes.done;
    clearTimeout(timer);
    process.exit(0);
}
const expected={playerSector:'1',entityFaction:'1',fleetCache:'1',sectorUnload:'1',worldSave:'1'};
const received={};
const subscription=await watchServerSignals(process.cwd(), event=>{
    assert.equal(event.type,'activity');
    for (const [name,value] of Object.entries(event.counts)) {
        assert.equal(value,expected[name]);
        assert.ok(!Object.hasOwn(received,name));
        received[name]=value;
    }
    if(Object.keys(received).length===5) subscription.close();
});
const timeout=setTimeout(()=>{console.error('No activity from StarLoader');process.exitCode=1;subscription.close();},5000);
try{
    await writeFile('consumer.ready','');
    await subscription.done;
    assert.deepEqual(received,expected);
}finally{clearTimeout(timeout);}
