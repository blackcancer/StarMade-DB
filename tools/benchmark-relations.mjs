/** Compare equivalent query shapes on disposable data only. */
import assert from 'node:assert/strict';
import {createTestWorld, withDatabase} from '../dist/core/index.js';

const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        const query=async sql=>(await lease.execute(sql,[],{batchRows:true,exactValues:true})).rows;
        /** Alternate order after warmup and compare every result to an independent oracle. */
        async function compare(name,operations,expected){
            for(let i=-1;i<7;i++){
                const entries=Object.entries(operations);
                for(const [mode,sql] of i%2?entries:entries.reverse()){
                    const start=performance.now();
                    const groups=[];
                    for(const statement of sql)groups.push(await query(statement));
                    const ms=performance.now()-start;
                    const rows=mode==='join'?groups[0].filter(row=>row[2]!=null).map(row=>row.slice(2)):groups.at(-1);
                    assert.deepEqual(rows,expected);
                    if(name.startsWith('fleet')){
                        assert.equal(groups[0][0][0],'7');
                        assert.equal(groups[0][0][1].length,name.endsWith('wide')?4096:4);
                    }
                    if(i>=0)console.log(JSON.stringify({name,mode,ms,queries:sql.length,jsonBytes:Buffer.byteLength(JSON.stringify(groups))}));
                }
            }
        }
        try{
            await query("INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,MESSAGE_LOG) VALUES (7,10,'demo',REPEAT('a',4096))");
            for(const n of [0,1,100]){
                if(n){
                    const series=' FROM UNNEST(SEQUENCE_ARRAY('+(n===1?1:2)+','+n+',1)) AS T(X)';
                    await query("INSERT INTO ENTITIES SELECT X+1000,'E'||X,0,0,0,5,'E',0"+series);
                    await query("INSERT INTO FLEET_MEMBERS(ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) SELECT X+1000,7,X+1000,X,-1,0"+series);
                }
                for(const [width,col] of [['small','NAME'],['wide','MESSAGE_LOG']]){
                    const parent='SELECT F.ID,F.'+col;
                    await compare('fleet-'+n+'-'+width,{
                        split:[parent+' FROM FLEETS F WHERE F.ID=7','SELECT ENTITY_ID FROM FLEET_MEMBERS WHERE FLEET_ID=7 ORDER BY LIST_INDEX'],
                        join:[parent+',M.ENTITY_ID FROM FLEETS F LEFT JOIN FLEET_MEMBERS M ON F.ID=M.FLEET_ID WHERE F.ID=7 ORDER BY M.LIST_INDEX']
                    },Array.from({length:n},(_,i)=>[String(i+1001)]));
                }
            }
            await query('INSERT INTO SECTORS(ID,X,Y,Z) SELECT V,V,0,0 FROM UNNEST(SEQUENCE_ARRAY(-2048,2048,1)) AS T(V)');
            await query('INSERT INTO SECTORS(ID,X,Y,Z) VALUES (3000,3,4,0),(3001,4,4,4),(3002,-2147483648,2147483647,0)');
            const square=['X','Y','Z'].map(c=>'CAST('+c+' AS DECIMAL(30))*'+c).join('+');
            const cube=['X','Y','Z'].map(c=>c+' BETWEEN -5 AND 5').join(' AND ');
            const exact=square+'<=25 ORDER BY ID';
            const select='SELECT ID FROM SECTORS WHERE ';
            const shapes={sphere:[select+exact],prefilter:[select+cube+' AND '+exact]};
            await compare('radius',shapes,[...Array.from({length:11},(_,i)=>[String(i-5)]),['3000']]);
            for(const [mode,[sql]] of Object.entries(shapes)){
                const plan=await query('EXPLAIN PLAN FOR '+sql);
                assert.ok(plan.length);
                console.log(JSON.stringify({mode,plan}));
            }
        }finally{await pool.releaseConnection(lease);}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
