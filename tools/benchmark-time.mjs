/** Compare JDBC wall times around European DST transitions in fresh JVMs. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await withDatabase(world.config,async db=>{
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        try{
            for(const wall of ['2026-03-29 01:59:59.123456','2026-03-29 03:00:00.654321',
                '2026-10-25 02:30:00.123456','2026-10-25 03:00:00.654321']){
                const [date,time]=wall.split(' ');
                const sql=`SELECT DATE '${date}' D,TIME '${time.slice(0,8)}' T,TIMESTAMP '${wall}' S,
                    CAST(NULL AS DATE) ND,CAST(NULL AS TIME) NT,CAST(NULL AS TIMESTAMP) NS FROM (VALUES(0)) AS T(X)`;
                for(const batchRows of [false,true]){
                    const result=await lease.execute(sql,[],{batchRows,exactValues:true,explainReader:true});
                    assert.equal(result.reader,batchRows?"block":"disabled");
                    console.log(JSON.stringify({zone:process.env.TZ,wall,batchRows,reader:result.reader,rows:result.rows}));
                    assert.deepEqual(result.rows,[[date,time.slice(0,8),wall,null,null,null]]);
                }
            }
        }finally{await pool.releaseConnection(lease);}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
