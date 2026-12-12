/** Compare the same synthetic world across two prebuilt SDK trees, one JVM per run. */
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const {createTestWorld,withDatabase}=await import(pathToFileURL(resolve(process.argv[2]??'.','dist/core/index.js')));
const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const current=typeof db.fleetProjection==='function';
        const pool=db.queries.getConnectionManager();
        const lease=await pool.getConnection();
        const run=async sql=>(await lease.execute(sql,[],{batchRows:true,exactValues:true})).rows;
        try{
            const series=' FROM UNNEST(SEQUENCE_ARRAY(100,4099,1)) AS T(X)';
            await run("INSERT INTO FLEETS (ID,FLAGSHIP_ID,NAME,OWNER) VALUES (2,10,'Second','owner')");
            await run("INSERT INTO ENTITIES SELECT X,'E'||X,0,0,0,5,'node',0"+series);
            await run("INSERT INTO FLEET_MEMBERS(ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) SELECT X,1,X,X,0,1"+series);
            await run("INSERT INTO FLEET_MEMBERS(ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) VALUES (42,2,10,1,0,1)");
            await run('CREATE MEMORY TABLE WIDE(ID INTEGER PRIMARY KEY,PAYLOAD VARBINARY(18000000))');
            await run("INSERT INTO WIDE SELECT X,X'00'"+series);
            await lease.execute('UPDATE WIDE SET PAYLOAD=? WHERE ID=500',[Buffer.alloc(1100000,7)]);
            const wide='SELECT ID,PAYLOAD FROM WIDE ORDER BY ID';
            for(const mode of ['page','fleet','statistics','wide']){
                const times=[];
                let bytes;
                for(let i=-3;i<15;i++){
                    const start=performance.now();
                    let value;
                    if(mode==='wide'){
                        value=[];
                        for await(const part of lease.stream(wide,1000))value.push(...part.rows);
                    }else if(mode==='page')value=(await db.page('ENTITIES',['X','NAME'],{limit:1000})).rows;
                    else if(mode==='fleet'){
                        const limits={perFleet:5,total:10};
                        value=current?await db.fleetProjection([1,2],{fleet:['NAME'],member:['LIST_INDEX'],entity:['UID']},limits)
                            :await db.fleetSummary([1,2],limits);
                    }else if(current)value=await db.statistics('ENTITIES',{rows:'count',max:{max:'ID'},min:{min:'ID'}});
                    else{
                        value={};
                        for(const [key,expr] of [['rows','COUNT(*)'],['max','MAX(ID)'],['min','MIN(ID)']])
                            value[key]=String((await run('SELECT '+expr+' FROM ENTITIES'))[0][0]);
                    }
                    if(i>=0)times.push(performance.now()-start);
                    bytes=Buffer.byteLength(JSON.stringify(value));
                    if(mode==='wide'){
                        assert.equal(value.length,4000);
                        value.forEach(([x,text],j)=>{assert.equal(x,j+100);assert.equal(text.length,x===500?1100000:1);});
                    }else if(mode==='page'){
                        assert.equal(value.length,1000);
                        assert.deepEqual(value[999],{X:0,NAME:'node'});
                    }else if(mode==='fleet')assert.deepEqual(value.map(x=>x.members.length),[5,current?1:0]);
                    else assert.deepEqual(value,{rows:'4002',max:'9007199254740993',min:'10'});
                }
                times.sort((a,b)=>a-b);
                console.log(JSON.stringify({current,mode,bytes,median:times[7],max:times[14],peakKiB:process.resourceUsage().maxRSS}));
            }
            if(current)await assert.rejects(run("SELECT REPEAT('t',8500000) FROM (VALUES(0)) AS T(X)"),/16 MiB/);
        }finally{await pool.releaseConnection(lease);}
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
