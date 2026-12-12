import assert from 'node:assert/strict';
import {createTestWorld, withDatabase, encodeExportRow} from '../../src/core/index.js';

describe('Resumable SDK exports',function(){
    this.timeout(30000);
    it('encodes nulls, binary, dates, strings and exact identifiers unambiguously',()=>{
        const row = {ID:9007199254740993n,NAME:'A,"B"\n',EMPTY:null,B: new Int8Array([-1]),D:new Date(0),N:1};
        assert.deepEqual(JSON.parse(encodeExportRow(row,'ndjson')),{
            ID:'9007199254740993',NAME:row.NAME,EMPTY:null,B:'/w==',D:'1970-01-01T00:00:00.000Z',N:1});
        assert.equal(encodeExportRow(row,'csv'),'"9007199254740993","A,""B""\n",,"/w==","1970-01-01T00:00:00.000Z","1"\r\n');
        assert.equal(encodeExportRow({a:'',b:null},'csv'),'"",\r\n');
        assert.throws(()=>encodeExportRow({},'bad' as any));
    });
    it('only acknowledges a complete page after a successful asynchronous write',async()=>{
        const world=await createTestWorld();
        try {
            await world.seedFleet();
            await withDatabase(world.config,async db=>{
                const writes:string[]=[];
                let cursor:string|undefined;
                const run=()=>db.exportRows('ENTITIES',['ID'],async line=>{
                    if (writes.length===1) throw new Error('sink');
                    writes.push(line);
                },{limit:1,checkpoint:async token=>{cursor=token;}});
                await assert.rejects(run,/sink/);
                assert.ok(cursor);
                assert.deepEqual(writes,['{"ID":"10"}\n']);
                const result=await db.exportRows('ENTITIES',['ID'],async line=>{writes.push(line);},{cursor,format:'csv'});
                assert.equal(result.rows,1);
                assert.equal(writes[1],'"9007199254740993"\r\n');
                const ctrl=new AbortController();
                await assert.rejects(()=>db.exportRows('ENTITIES',['UID'],async()=>{ctrl.abort();},{signal:ctrl.signal}),{name:'AbortError'});
                await assert.rejects(()=>db.exportRows('ENTITIES',['UID'],async()=>{},{signal:ctrl.signal}),{name:'AbortError'});
                const empty=await db.exportRows('NPC_STATS',['ID'],async()=>assert.fail());
                assert.equal(empty.rows,0);
                assert.equal(empty.firstRowMs,null);
                const all=await db.exportRows('ENTITIES',['ID'],async()=>{},{limit:1,signal:new AbortController().signal});
                assert.ok(all.lastRowMs! >= all.firstRowMs! && all.consumerMs>=0);
                assert.equal(all.rows,2);
            });
        } finally {await world.close();}
    });
});

it('encodes an unsigned byte view without exposing its backing slab',()=>{
    assert.equal(encodeExportRow({b:Buffer.from([1,2,3]).subarray(1,2)},'ndjson'),'{"b":"Ag=="}\n');
});
