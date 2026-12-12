/** Compare per-row checks with grouped foreign keys and contiguous write shapes on one lease. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const manager=db.manager.getModule('TransactionManager');
        await manager.executeTransaction(async tx=>{
            await tx.execute('CREATE MEMORY TABLE PROBE_CHILD (ID INTEGER PRIMARY KEY, ENTITY_ID BIGINT REFERENCES ENTITIES(ID), LABEL VARCHAR(40))');
            await tx.execute("INSERT INTO PROBE_CHILD VALUES (1,NULL,'a'),(2,NULL,'b')");
        });
        const operations=Array.from({length:40},(_,i)=>({
            id:i%2?'10':'9007199254740993',column:i%10<6?'link':'label',value:'test-'+i
        }));
        /** Validate distinct target IDs before executing contiguous runs without reordering. */
        async function run(rows,grouped){
            let checks=0,batches=0;
            const start=performance.now();
            await manager.executeTransaction(async tx=>{
                const targets=new Set();
                if(grouped){
                    const keys=[...new Set(rows.map(r=>r.id))];
                    for(let i=0;i<keys.length;i+=16){
                        const chunk=keys.slice(i,i+16);
                        const result=await tx.execute('SELECT ID FROM ENTITIES WHERE ID IN ('+chunk.map(()=>'?').join(',')+')',chunk);
                        result.rows.forEach(([id])=>targets.add(String(id)));
                        checks++;
                    }
                }
                for(let i=0;i<rows.length;){
                    const column=rows[i].column;
                    assert.ok(['link','label'].includes(column));
                    const sets=[];
                    do{
                        const {id,value}=rows[i];
                        if(!grouped){
                            const found=await tx.execute('SELECT ID FROM ENTITIES WHERE ID=?',[id]);
                            if(found.rows.length)targets.add(id);
                            checks++;
                        }
                        if(!targets.has(id))throw new Error('Missing target at index '+i);
                        sets.push(column==='link'?[id,value,1+i%2]:[value,1+i%2]);
                        i++;
                    }while(grouped&&rows[i]?.column===column);
                    const counts=await tx.executeWriteBatch({sql:column==='link'?'UPDATE PROBE_CHILD SET ENTITY_ID=?,LABEL=? WHERE ID=?':'UPDATE PROBE_CHILD SET LABEL=? WHERE ID=?',parameterSets:sets});
                    assert.deepEqual([...counts],sets.map(()=>1));
                    batches++;
                }
                const actual=await tx.execute('SELECT ENTITY_ID,LABEL FROM PROBE_CHILD ORDER BY ID');
                assert.deepEqual(actual.rows,[['9007199254740993','test-38'],['10','test-39']]);
            },{maxRetries:1});
            return {grouped,checks,batches,ms:performance.now()-start};
        }
        for(let i=-1;i<5;i++){
            for(const grouped of i%2?[true,false]:[false,true]){
                const result=await run(operations,grouped);
                if(i>=0)console.log(JSON.stringify(result));
            }
        }
        await assert.rejects(run([...operations,{id:'999',column:'link',value:'x'}],true),/index 40/);
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
