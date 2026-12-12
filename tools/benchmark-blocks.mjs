/** Sweep the raw JDBC helper independently of the public cursor's 1,000-row cap. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';
import {createRowBatchReader} from '../dist/core/modules/connection/JDBCRowBatch.js';

const world=await createTestWorld();
try {
    await withDatabase(world.config,async db=>{
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        try{
            const statement=await lease.conn.createStatement();
            try{
                const sql="SELECT X AS ID, CAST('sample' AS VARCHAR(16)) AS LABEL FROM UNNEST(SEQUENCE_ARRAY(1,8192,1)) AS T(X) ORDER BY X";
                /** Check every row while measuring the cost of stopping after the first result. */
                async function scan(size){
                    const start=performance.now();
                    const result=await statement.executeQuery(sql);
                    try {
                        const read=createRowBatchReader(result.getMetaData().getAllColumnMeta());
                        assert.ok(read);
                        let count=0,calls=0,firstMs,wasted;
                        do{
                            const rows=await read(result.resultSet,size);
                            calls++;
                            if(!count){
                                firstMs=performance.now()-start;
                                wasted=rows.length-1;
                            }
                            assert.equal(rows.length,size);
                            for(const [id,label] of rows){
                                assert.equal(id,++count);
                                assert.equal(label,'sample');
                            }
                        }while(count<8192);
                        assert.equal(count,8192);
                        return {size,calls,firstMs,wasted,totalMs:performance.now()-start};
                    }finally{result.resultSet.closeSync();}
                }
                const sizes=[32,64,128,256,512,1024,2048,4096];
                for(let i=-1;i<7;i++){
                    for(const size of sizes.reverse()){
                        const sample=await scan(size);
                        if(i>=0)console.log(JSON.stringify(sample));
                    }
                }
            }finally{await statement.close();}
        }finally{await pool.releaseConnection(lease);}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
