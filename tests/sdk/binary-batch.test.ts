import assert from 'node:assert/strict';
import { FleetCommandObject, documentRevision } from 'starmade-decoder';
import { createTestWorld, withDatabase, diffByteRanges } from '../../src/core/index.js';

describe('Bounded binary operations', function () {
    this.timeout(30000);
    it('counts all changed bytes without retaining unbounded ranges', () => {
        const a = Buffer.from([1,2,3,4,5]);
        const b = Buffer.from([1,0,0,4,9,10]);
        assert.deepEqual(diffByteRanges(a,b),{changedBytes:4,ranges:[{start:1,end:3},{start:4,end:6}],truncated:false});
        assert.deepEqual(diffByteRanges(b,a,1),{changedBytes:4,ranges:[{start:1,end:3}],truncated:true});
        assert.deepEqual(diffByteRanges(a,a,0).ranges,[]);
        assert.equal(diffByteRanges(a,b,0).truncated,true);
        assert.throws(()=>diffByteRanges(a,b,-1));
        assert.throws(()=>diffByteRanges(a,b,10001));
    });

    it('projects bounded reads, validates by code and atomically rejects stale writes',async()=>{
        const world=await createTestWorld();
        const field='FLEETS.COMMAND';
        const idle=FleetCommandObject.create(1n,'IDLE').toBytes();
        const move=FleetCommandObject.create(1n,'MOVE_FLEET').toBytes();
        try {
            await world.seedFleet();
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                for(const [id,value] of [[2,idle],[3,Buffer.from([255])],[4,Buffer.from([255])]]) {
                    await db.queries.executeParameterizedQuery('INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,OWNER,COMMAND) VALUES (?,?,?,?,?)',[id,10,'test','user',value]);
                }
                const meta=await db.binaryCells(field,[1,2,99],{mode:'metadata'});
                assert.deepEqual(meta,[{size:null},{size:idle.length},null]);
                const raw=await db.binaryCells(field,[2,2,1],{mode:'bytes'});
                assert.deepEqual(raw,[{bytes:idle},{bytes:idle},{bytes:null}]);
                assert.notEqual(raw[0]?.bytes,raw[1]?.bytes);
                const rev=await db.binaryCells(field,[1,2],{mode:'revision'});
                assert.deepEqual(rev,[{revision:null},{revision:documentRevision(idle)}]);
                assert.deepEqual(await db.binaryCells(field,[]),[]);
                await assert.rejects(()=>db.binaryCells(field,[2],{maxBytes:1}),/budget/);
                await assert.rejects(()=>db.binaryCells(field,[2],{maxBytes:-1}),/budget/);
                await assert.rejects(()=>db.binaryCells(field,[2,2],{maxBytes:idle.length}),/budget/);
                const summary=await db.validateBinary(field,1);
                assert.equal(summary.checked,4);
                assert.equal(summary.invalid,2);
                assert.equal(summary.samples.length,1);
                assert.equal(summary.codes.E_FORMAT,2);
                assert.equal((await db.validateBinary(field)).samples.length,2);
                await assert.rejects(()=>db.validateBinary(field,-1));
                const trace=await db.trace(()=>db.binaryCells(field,[2,3,1,99,2]));
                assert.equal(trace.queries,1);
                const [cell,broken,empty,absent,copy]=trace.value;
                assert.equal(absent,null);
                assert.equal(broken?.inspection?.ok,false);
                assert.equal(cell?.inspection?.ok,true);
                assert.notEqual(cell?.bytes,copy?.bytes);
                const first=db.editCell(empty!,idle);
                const second=db.editCell(cell!,move);
                assert.equal(first.description.sizeDelta,idle.length);
                assert.equal(second.description.expectedRevision,documentRevision(idle));
                cell!.bytes!.fill(0);
                second.after.bytes.fill(0);
                await assert.rejects(()=>db.applyEdits([first,first]),/duplicate/i);
                await assert.rejects(()=>db.applyEdits([{...first}]),/scope/i);
                await db.applyEdits([]);
                await second.apply();
                await assert.rejects(()=>db.applyEdits([first,second]),/revision changed/);
                assert.equal((await db.readBinaryCell(field,1))?.bytes,null);
                assert.deepEqual((await db.readBinaryCell(field,2))?.bytes,move);
                const latest=await db.readBinaryCell(field,2);
                await db.applyEdits([first,db.editCell(latest!,idle)]);
                assert.deepEqual((await db.readBinaryCell(field,1))?.bytes,idle);
                assert.deepEqual((await db.readBinaryCell(field,2))?.bytes,idle);
                assert.throws(()=>db.editCell({...latest!},idle),/scope/i);
                assert.throws(()=>db.editCell(latest!,Buffer.from([255])));
            });
            await withDatabase({...world.config,connection:{readOnly:false},modules:{enableAdvancedCaching:false}},async db=>{
                const latest=await db.readBinaryCell(field,2);
                await db.applyEdits([db.editCell(latest!,move)]);
                assert.deepEqual((await db.readBinaryCell(field,2))?.bytes,move);
            });
            await withDatabase(world.config,async db=>{
                await assert.rejects(()=>db.applyEdits([]),/writable/);
            });
        } finally {await world.close();}
    });
});
