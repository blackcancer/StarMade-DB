/** Compare equivalent SDK operations on a disposable fleet, alternating the execution order. */
import assert from 'node:assert/strict';
import { FleetCommandObject, documentRevision } from 'starmade-decoder';
import { withDatabase, createTestWorld } from '../dist/core/index.js';
import { decoderProvenance } from '../scripts/decoder-provenance.mjs';

const decoder = decoderProvenance(process.cwd());
const field = 'FLEETS.COMMAND';
const ids = Array.from({length:32},(_,i)=>i+2);
const bytes = FleetCommandObject.create(1n,'IDLE',[{kind:'string',value:'x'.repeat(512)}]).toBytes();
const revision = documentRevision(bytes);
const world = await createTestWorld();
try {
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        for (const id of ids) await db.queries.executeParameterizedQuery(
            'INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,OWNER,COMMAND) VALUES (?,?,?,?,?)',[id,10,'test','user',bytes]);
        const workloads = {
            sequential:async()=>{
                const cells=[];
                for (const id of ids) cells.push(await db.readBinaryCell(field,id));
                return cells;
            },
            batch:()=>db.binaryCells(field,ids),
            metadata:()=>db.binaryCells(field,ids,{mode:'metadata'}),
            hashes:()=>db.binaryCells(field,ids,{mode:'revision'}),
            raw:()=>db.binaryCells(field,ids,{mode:'bytes'}),
            diagnostics:()=>db.selectWithDiagnostics('FLEETS',['ID','NAME'],{orderBy:'ID'}),
            objects:()=>db.select('FLEETS',['ID','NAME'],{orderBy:'ID'}),
            tuples:()=>db.selectTuples('FLEETS',['ID','NAME'],{orderBy:'ID'})
        };
        const entries=Object.entries(workloads);
        const samples=Object.fromEntries(entries.map(([name])=>[name,[]]));
        const expected=await workloads.objects();
        for (let round=-3; round<21; ++round) {
            for (const [name,run] of entries.reverse()) {
                const start=performance.now();
                const value=await run();
                const elapsed=performance.now()-start;
                if (round>=0) samples[name].push(elapsed);
                if (name==='diagnostics') assert.deepEqual(value.rows,expected);
                else if (name==='objects') assert.deepEqual(value,expected);
                else if (name==='tuples') assert.deepEqual(value.rows,expected.map(row=>[row.ID,row.NAME]));
                else {
                    assert.equal(value.length,ids.length);
                    for (const cell of value) {
                        if (name==='metadata') assert.equal(cell.size,bytes.length);
                        else if (name==='raw') assert.deepEqual(cell.bytes,bytes);
                        else {
                            assert.equal(cell.revision,revision);
                            if (name!=='hashes') assert.equal(cell.inspection.ok,true);
                        }
                    }
                }
            }
        }
        const ms=Object.fromEntries(entries.map(([name])=>{
            const sorted=samples[name].toSorted((a,b)=>a-b);
            return [name,{p50:sorted[10],p95:sorted[19]}];
        }));
        console.log(JSON.stringify({decoder,node:process.version,bytes:bytes.length,ms,samples}));
    });
} finally { await world.close(); }
process.stdout.write('',()=>process.exit(0));
