/** Compare the SDK entry points on synthetic data. Preserve raw timings and assert result parity. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from 'starmade-db';
import {blueprintPreview} from 'starmade-db/offline';
import {BlueprintDocument,emptySegment,emptySmd3File,setBlock,writeSmd3} from 'starmade-decoder';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** Alternate order each pass. The first pair warms both code paths. */
async function compare(name,base,candidate){
    for(let i=-1;i<7;i++){
        const pair=[];
        for(const [mode,run] of i%2?[['base',base],['candidate',candidate]]:[['candidate',candidate],['base',base]]){
            const start=performance.now();
            pair.push(await run());
            const ms=performance.now()-start;
            if(i>=0)console.log(JSON.stringify({name,mode,i,ms}));
        }
        assert.deepEqual(pair[0],pair[1]);
    }
}

const folder=mkdtempSync(join(tmpdir(),'sdk-adopted-'));
try{
    mkdirSync(join(folder,'DATA'));
    writeFileSync(join(folder,'header.smbph'),Buffer.alloc(36));
    const segment=emptySegment();
    setBlock(segment,0,0,0,{type:11,hp:127,orientation:0,active:false});
    writeFileSync(join(folder,'DATA','Ship.0.0.0.smd3'),writeSmd3({...emptySmd3File(),segments:[segment]}));
    const input=BlueprintDocument.fromFolder(folder).toBuffer();
    await compare('20 archives',
        ()=>Array.from({length:20},()=>BlueprintDocument.fromSment(input).toBuffer()),
        ()=>{
            const preview=blueprintPreview();
            return Array.from({length:20},()=>preview.inspect(input).bytes);
        });
}finally{rmSync(folder,{recursive:true,force:true});}
const world=await createTestWorld();
try{
    await world.seedFleet();
    const ids=Array.from({length:20},(_,i)=>String(i+1));
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        await db.atomic(async tx=>{
            await tx.controller('FLEETS').insert(['ID','NAME','FLAGSHIP_ID'],
                ids.slice(1).map(ID=>({ID,NAME:'Fleet '+ID,FLAGSHIP_ID:'10'})));
        });
        await db.queries.executeQuery('INSERT INTO SECTORS(ID,X,Y,Z) SELECT V,V,0,0 FROM UNNEST(SEQUENCE_ARRAY(-2048,2048,1)) AS T(V)');
    });
    await withDatabase(world.config,async db=>{
        await compare('small fleet',async()=>{
            const [fleet]=await db.select('FLEETS',['ID','NAME'],{where:{ID:'1'}});
            const members=await db.select('FLEET_MEMBERS',['ENTITY_ID'],{where:{FLEET_ID:'1'},orderBy:'LIST_INDEX'});
            return {id:fleet.ID,name:fleet.NAME,entityIds:members.map(m=>m.ENTITY_ID),hasMore:false};
        },()=>db.fleetRoster(1));
        await compare('20 rosters',async()=>{
            const rows=[];
            for(const id of ids)rows.push(await db.fleetRoster(id));
            return rows;
        },()=>db.fleetRosters(ids));
        const pq=db.manager.getModule('parameterized-query');
        const read=async blockSize=>(await pq.execute('SELECT ID,X,Y,Z FROM SECTORS ORDER BY ID',[],{batchRows:true,blockSize})).rows;
        await compare('4097 markers',()=>read(256),()=>read(2048));
        const point={x:0,y:0,z:0,radius:5};
        await compare('sphere',async()=>{
            const {rows}=await pq.execute('SELECT ID,X,Y,Z FROM SECTORS WHERE CAST(X AS DECIMAL(22))*X+CAST(Y AS DECIMAL(22))*Y+CAST(Z AS DECIMAL(22))*Z<=25 ORDER BY ABS(X),ID LIMIT 101',[],{batchRows:true});
            return rows.map(([ID,X,Y,Z])=>({ID,X,Y,Z}));
        },async()=>(await db.nearbySectors(point)).rows);
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
