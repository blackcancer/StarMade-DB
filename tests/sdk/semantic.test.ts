import assert from 'node:assert/strict';
import {Inventory, ItemStack, Tags, writeTo} from 'starmade-decoder';
import {semanticDiff, preparePlayerInventoryEdit, shareDiagnostic} from '../../src/core/index.js';

describe('Semantic review',()=>{
    it('keeps content and revision comparisons independent',()=>{
        const empty=Buffer.alloc(16);
        const extended=Buffer.alloc(19);
        const same=semanticDiff('SYSTEMS.RESOURCES',empty,extended);
        assert.equal(same.changed,false);
        assert.notEqual(same.beforeRevision,same.afterRevision);
        extended[2]=9;
        assert.equal(semanticDiff('SYSTEMS.RESOURCES',empty,extended).changed,true);
        const command=Buffer.alloc(13);
        const next=Buffer.from(command);
        next[7]=3;
        assert.equal(semanticDiff('FLEETS.COMMAND',command,next).changed,true);
        const player=writeTo(Tags.struct('PlayerState',[Tags.int(null,12),Tags.vector3f(null,1,2,3),Inventory.EMPTY.toTag()]));
        const current=preparePlayerInventoryEdit(player,[{slot:2,item:new ItemStack(2,5,3)},{slot:1,item:new ItemStack(1,2,1)}]).apply(player);
        const diff=semanticDiff('inventory',player,current);
        assert.equal(diff.kind,'inventory');
        if(diff.kind==='inventory')assert.deepEqual(diff.after.map(item=>item.slot),[1,2]);
        assert.equal(semanticDiff('inventory',current,current).changed,false);
        assert.throws(()=>semanticDiff('unknown' as any,empty,empty),/Unsupported/);
    });
    it('removes all free text, unknown codes, paths and bytes from a shareable diagnostic',()=>{
        const marker='PRIVATE_TEST_SENTINEL';
        const sensitive={message:marker,sql:marker,path:'/tmp/'+marker,player:marker,bytes:Buffer.from(marker)};
        assert.deepEqual(shareDiagnostic({...sensitive,code:'E_FORMAT',offset:0}),{code:'E_FORMAT',offset:0});
        for(const input of [null,marker,{code:marker,offset:-1},{code:'E_'+marker,offset:1.5}]){
            assert.deepEqual(shareDiagnostic(input),{code:'UNKNOWN'});
        }
    });
});
