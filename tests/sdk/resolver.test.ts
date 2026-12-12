import assert from 'node:assert/strict';
import {mkdtemp,writeFile,symlink,rm,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {indexEntityFiles} from '../../src/sdk/EntityFiles.js';

describe('Offline entity file resolution',()=>{
    it('never chooses an ambiguous name or follows a link',async()=>{
        const root=await mkdtemp(join(tmpdir(),'entity-files-'));
        const file=(id:string)=>join(root,'ENTITY_'+id+'.ent');
        try {
            for(const id of ['SHIP_x','SPACESTATION_x','PLAYERSTATE_y','SHIP_z','SHOP_a','FLOATINGROCK_b']) await writeFile(file(id),'abc');
            await writeFile(join(root,'other.tag'),'ignored');
            await symlink(file('SHIP_x'),file('SHIP_link'));
            const index=await indexEntityFiles(root);
            assert.equal((await index('x')).status,'ambiguous');
            assert.equal((await index('missing')).status,'missing');
            assert.equal((await index('SHIP_link')).status,'missing');
            assert.equal((await index('../SHIP_x')).status,'missing');
            assert.equal((await index('y',2)).status,'oversize');
            await assert.rejects(()=>index('x',-1));
            const match=await index('ENTITY_SHIP_x',3);
            assert.equal(match.status,'found');
            if(match.status==='found') assert.equal(match.bytes.toString(),'abc');
            assert.equal((await index('SHIP_x')).status,'found');
            await rename(file('SHIP_z'),file('SHIP_tmp'));
            await writeFile(file('SHIP_z'),'xyz');
            assert.equal((await index('z')).status,'stale');
            await rm(file('SHOP_a'));
            assert.equal((await index('a')).status,'stale');
            await rm(file('FLOATINGROCK_b'));
            await symlink(file('SHIP_x'),file('FLOATINGROCK_b'));
            assert.equal((await index('b')).status,'stale');
        } finally {await rm(root,{recursive:true,force:true});}
    });
});

it('rejects short reads and replacements during a read',async()=>{
    const {open}=await import('node:fs/promises');
    const sinon=(await import('sinon')).default;
    const root=await mkdtemp(join(tmpdir(),'entity-race-'));
    const path=join(root,'ENTITY_SHIP_test.ent');
    await writeFile(path,'abc');
    const handle=await open(path,'r');
    const prototype=Object.getPrototypeOf(handle);
    await handle.close();
    try {
        const get=await indexEntityFiles(root);
        await assert.rejects(()=>get('test',0x80000000));
        const original=prototype.read;
        const read=sinon.stub(prototype,'read');
        read.onFirstCall().resolves({bytesRead:0});
        read.onSecondCall().callsFake(async function(this:any,...args:any[]){
            const result=await original.apply(this,args);
            await writeFile(path,'changed');
            return result;
        });
        assert.equal((await get('test')).status,'stale');
        assert.equal((await get('test')).status,'stale');
        assert.equal(read.callCount,2);
    } finally {sinon.restore();await rm(root,{force:true,recursive:true});}
});
