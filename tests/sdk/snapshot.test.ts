import assert from 'node:assert/strict';
import {createTestWorld, withDatabase, diffSchema} from '../../src/core/index.js';

describe('Structural metadata',function(){
    this.timeout(30000);
    it('captures public schema in constant queries without application scans',async()=>{
        const world=await createTestWorld();
        try{
            await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
                const first=await db.trace(()=>db.schemaSnapshot());
                assert.equal(first.queries,3);
                const before=first.value;
                assert.equal(before.version,1);
                assert.ok(before.keys.some(k=>k.table==='FLEETS'&&k.target==='ENTITIES'&&k.targetColumn==='ID'));
                assert.deepEqual(before.keys.filter(k=>k.table==='NPC_STATS').map(k=>k.column),['ID','SYS_X','SYS_Y','SYS_Z']);
                assert.ok(before.indexes.some(i=>i.table==='FLEETS'&&i.column==='ID'));
                assert.equal(before.columns.find(c=>c.table==='FLEETS'&&c.column==='NAME')?.length,'128');
                assert.deepEqual(diffSchema(before,await db.schemaSnapshot()),[]);
                await db.manager.getModule<any>('TransactionManager').executeTransaction((tx:any)=>
                    tx.execute('ALTER TABLE CUSTOM_EXTENSION ADD FLAG DECIMAL(12,3)',[]));
                const after=await db.schemaSnapshot();
                const changes=diffSchema(before,after);
                assert.equal(changes.length,1);
                assert.equal(changes[0].section,'columns');
                assert.deepEqual(changes[0].added,[{table:'CUSTOM_EXTENSION',column:'FLAG',position:'2',
                    type:'DECIMAL',nullable:true,length:null,precision:'12',scale:'3'}]);
                assert.deepEqual(diffSchema(after,before)[0].removed,changes[0].added);
                assert.throws(()=>diffSchema({...after,version:2 as any},before),/version/);
                assert.throws(()=>diffSchema(before,{...after,version:2 as any}),/version/);
            });
        }finally{await world.close();}
    });
});
