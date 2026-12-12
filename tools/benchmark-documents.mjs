/** Compare Decoder edit shapes and bounded workers without opening a world or using game files. */
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {BlockConfig,BlockDefinition,Inventory,ItemStack,Tags,writeTo,prepareCataloguePatch,DocumentPool} from 'starmade-decoder';
import {preparePlayerInventoryEdit} from '../dist/sdk/DocumentEdits.js';
import {decoderProvenance} from '../scripts/decoder-provenance.mjs';

const decoder=decoderProvenance(process.cwd());
const player=writeTo(Tags.struct('PlayerState',[Tags.int(null,12),Tags.vector3f(null,1,2,3),Inventory.EMPTY.toTag()]));
const edits=Array.from({length:64},(_,i)=>({slot:i%32,item:new ItemStack(i%32,5,i+1)}));
const catalogue=BlockConfig.fromBlocks(Array.from({length:32},(_,i)=>BlockDefinition.create({id:i+1,name:'Block '+i,xmlTypeName:'BLOCK_'+i})));
const changes=edits.map(({slot},i)=>({id:slot+1,update:{name:'Updated '+i}}));
const cases={
    inventorySingle:()=>edits.reduce((doc,edit)=>preparePlayerInventoryEdit(doc,[edit]).apply(doc),player),
    inventoryGrouped:()=>preparePlayerInventoryEdit(player,edits).apply(player),
    catalogueSingle:()=>changes.reduce((cat,edit)=>prepareCataloguePatch(cat,[edit]).apply(cat),catalogue).toXml(),
    catalogueGrouped:()=>prepareCataloguePatch(catalogue,changes).apply(catalogue).toXml()
};
assert.throws(()=>preparePlayerInventoryEdit(player,edits,{maxEdits:63}),{code:'E_LIMIT'});
assert.throws(()=>prepareCataloguePatch(catalogue,changes,63),{code:'E_LIMIT'});
const reference={inventory:cases.inventorySingle(),catalogue:cases.catalogueSingle()};
const samples={};
for(let i=-1;i<9;i++){
    const entries=Object.entries(cases);
    for(const [name,run] of i%2 ? entries.reverse():entries){
        const t=performance.now();
        const value=run();
        const ms=performance.now()-t;
        assert.deepEqual(value,reference[name.startsWith('inventory')?'inventory':'catalogue']);
        if(i>=0)(samples[name]??=[]).push(ms);
    }
}
const directory=await mkdtemp(join(tmpdir(),'sdk-docs-'));
const workers=[];
try {
    const paths=Array.from({length:32},(_,i)=>join(directory,i+'.ent'));
    await Promise.all(paths.map(path=>writeFile(path,reference.inventory)));
    for(const n of [1,2,4]){
        const pool=new DocumentPool(n);
        const run=path=>pool.run({path,format:'player-state',operation:'roundtrip',maxInputBytes:1048576});
        const delay=monitorEventLoopDelay({resolution:1});
        try {
            const cpu=process.cpuUsage();
            const t=performance.now();
            delay.enable();
            for(let i=0;i<paths.length;i+=n){
                for(const result of await Promise.all(paths.slice(i,i+n).map(run))){
                    assert.ok(result.ok);
                    assert.deepEqual(Buffer.from(result.bytes),reference.inventory);
                }
            }
            const ms=performance.now()-t;
            workers.push({n,ms,cpu:process.cpuUsage(cpu),peakKiB:process.resourceUsage().maxRSS,delayMs:delay.max/1e6});
        } finally {delay.disable();await pool.close();}
        await assert.rejects(()=>run(paths[0]),{code:'E_CONFLICT'});
    }
    const pool=new DocumentPool(1);
    const task={path:paths[0],format:'player-state',operation:'validate'};
    const pending=pool.run(task).catch(error=>error);
    await assert.rejects(()=>pool.run(task),{code:'E_LIMIT'});
    await pool.close();
    assert.equal((await pending).code,'E_IO');
} finally {await rm(directory,{force:true,recursive:true});}
console.log(JSON.stringify({decoder,samples,workers}));
