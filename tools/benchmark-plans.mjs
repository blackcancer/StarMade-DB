/** Compare plans before and after temporary indexes on an isolated generated world. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        const query=async sql=>(await lease.execute(sql,[],{batchRows:true})).rows;
        try{
            await query('CREATE MEMORY TABLE PLAYER_MESSAGES(ID BIGINT PRIMARY KEY,SENDER VARCHAR(64),RECEIVER VARCHAR(64),SENT BIGINT)');
            const cases=[
                ['viewport','SECTORS','X,Y,Z','X BETWEEN 1 AND 10 AND Y=0 AND Z=0','X BETWEEN 1 AND 2000',
                    "INSERT INTO SECTORS(ID,X,Y,Z) SELECT V,V,0,0"],
                ['conversation','PLAYER_MESSAGES','SENDER,RECEIVER,SENT',"(SENDER='A2' AND RECEIVER='B') OR (SENDER='B' AND RECEIVER='A2')","RECEIVER='B'",
                    "INSERT INTO PLAYER_MESSAGES SELECT V,'A'||V,'B',V"],
                ['name','PLAYERS','STARMADE_NAME',"STARMADE_NAME='P2'","STARMADE_NAME LIKE 'P%'",
                    "INSERT INTO PLAYERS SELECT 10000+V,'A'||V,'P'||V,0,0"],
                ['membership','FLEET_MEMBERS','FLEET_ID,LIST_INDEX','FLEET_ID=2','FLEET_ID=1',
                    "INSERT INTO FLEET_MEMBERS(ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) SELECT V+10000,CASE WHEN V=1 THEN 2 ELSE 1 END,V+10000,V,-1,0"]
            ];
            const series=' FROM UNNEST(SEQUENCE_ARRAY(1,2000,1)) AS T(V)';
            await query("INSERT INTO ENTITIES SELECT V+10000,'E'||V,0,0,0,5,'E',0"+series);
            await query('INSERT INTO FLEETS(ID,FLAGSHIP_ID) VALUES(2,10)');
            for(const [name,table,columns,narrow,broad,insert] of cases){
                const baseline=[];
                for(const indexed of [false,true]){
                    if(indexed){
                        await query('DELETE FROM '+table+' WHERE ID>='+(['membership','name'].includes(name)?10001:1)+' AND ID<='+(['membership','name'].includes(name)?12000:2000));
                        await query('CREATE INDEX PROBE_'+name+' ON '+table+'('+columns+')');
                    }
                    const start=performance.now();
                    await query(insert+series);
                    const writeMs=performance.now()-start;
                    for(const [i,predicate] of [narrow,broad].entries()){
                        const sql='SELECT ID FROM '+table+' WHERE '+predicate+' ORDER BY ID';
                        const plan=(await query('EXPLAIN PLAN FOR '+sql)).flat();
                        const rows=await query(sql);
                        assert.ok(rows.length);
                        if(indexed)assert.deepEqual(rows,baseline[i]);
                        else baseline.push(rows);
                        console.log(JSON.stringify({name,indexed,broad:!!i,writeMs,count:rows.length,plan}));
                    }
                }
            }
        }finally{await pool.releaseConnection(lease);}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
