/** Confirm bounded relation hydration, schema filtering and projection reproducibility on an offline fixture. */
import assert from 'node:assert/strict';
import {createTestWorld,withDatabase} from '../dist/core/index.js';
const world=await createTestWorld();
try{
    await world.seedFleet();
    await withDatabase({...world.config,connection:{readOnly:false}},async db=>{
        const tx=db.manager.getModule('TransactionManager');
        await tx.executeTransaction(async session=>{
            await session.execute("INSERT INTO FLEETS(ID,FLAGSHIP_ID,NAME) VALUES(2,10,'Other')");
            await session.execute('INSERT INTO FLEET_MEMBERS(ID,FLEET_ID,ENTITY_ID,LIST_INDEX,DOCKED_TO,FACTION) VALUES(9,2,10,7,0,0)');
            await session.execute('CREATE SCHEMA HIDDEN AUTHORIZATION DBA');
            await session.execute('CREATE MEMORY TABLE HIDDEN.ONLY_HERE(ID INTEGER PRIMARY KEY)');
            await session.execute('CREATE UNIQUE INDEX PUBLIC.PAIR ON PUBLIC.FLEETS(FLAGSHIP_ID,NAME)');
        });
        const schema=await db.trace(()=>db.schemaSnapshot(),3);
        assert.equal(schema.queries,3);
        for(const section of ['columns','keys','indexes'])assert.ok(!schema.value[section].some(row=>row.table==='ONLY_HERE'));
        assert.deepEqual(schema.value.indexes.filter(row=>row.name==='PAIR').map(row=>[row.column,row.nonUnique]),
            [['FLAGSHIP_ID',false],['NAME',false]]);
        const lookups=[];
        const original=db.selectByIds.bind(db);
        db.selectByIds=(table,columns,ids)=>{
            lookups.push({table,ids:[...ids]});
            return original(table,columns,ids);
        };
        const cards=await db.fleetProjection([1,2,1],{fleet:['NAME'],member:['LIST_INDEX'],entity:['UID']});
        assert.deepEqual(lookups.filter(x=>x.table==='ENTITIES').map(x=>x.ids),[['10','9007199254740993']]);
        assert.deepEqual(cards.map(card=>card.members.map(item=>item.member.LIST_INDEX)),[[0,1],[7],[0,1]]);
        assert.equal(cards[0].members[0].entity.UID,cards[1].members[0].entity.UID);
        console.log(JSON.stringify({schemaQueries:schema.queries,uniqueEntityKeys:lookups.at(-1).ids.length,memberships:3}));
    });
}finally{await world.close();}
process.stdout.write('',()=>process.exit(0));
