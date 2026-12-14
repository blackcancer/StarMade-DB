/** Check actual SDK delivery across JVM and Node process boundaries. */
import assert from 'node:assert/strict';
import {watchServerSignals} from '../dist/sdk/Changes.js';
import {writeFile} from 'node:fs/promises';
const expected={playerSector:'1',entityFaction:'1',fleetCache:'1',sectorUnload:'1',worldSave:'1'};
const received={};
const subscription=await watchServerSignals(process.cwd(), event=>{
    assert.equal(event.type,'activity');
    for (const [name,value] of Object.entries(event.counts)) {
        assert.equal(value,expected[name]);
        assert.ok(!Object.hasOwn(received,name));
        received[name]=value;
    }
    if(Object.keys(received).length===5) subscription.close();
});
const timeout=setTimeout(()=>{console.error('No activity from StarLoader');process.exitCode=1;subscription.close();},5000);
try{
    await writeFile('consumer.ready','');
    await subscription.done;
    assert.deepEqual(received,expected);
}finally{clearTimeout(timeout);}
