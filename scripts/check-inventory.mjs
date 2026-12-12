/** Check report order and recompute status totals without requiring any external research files. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const text = readFileSync(new URL('../docs/INVENTORY.md',import.meta.url),'utf8');
const groups = [10,12,10,15,20,12,10,10,12,14,13,14,2];
const ids = groups.flatMap((count,index) => Array.from({length:count},(_,n) =>
    String.fromCharCode(65+index) + String(n+1).padStart(2,'0')));
const entries = [...text.matchAll(/^\| ([A-Z]\d+) \| (\w+) \| (.+) \|$/gm)];
assert.deepEqual(entries.map(row=>row[1]),ids,'Report IDs must be unique and in order');
const states = ['Implemented','Partial','Evaluated','Experiment','Open'];
for (const [,id,state] of entries) assert.ok(states.includes(state),id+' has an unknown state');
const counts = Object.fromEntries(states.map(state=>[state,entries.filter(row=>row[2]===state).length]));
for (const [state,count] of Object.entries(counts)) {
    const rows = text.split('\n').filter(line=>line.startsWith('| '+state+' |'));
    assert.equal(rows.length,1);
    assert.ok(rows[0].startsWith('| '+state+' | '+count+' |'),state+' total is stale');
}
console.log(JSON.stringify({entries:entries.length,...counts}));
