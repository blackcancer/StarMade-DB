/** Exercise the benchmark comparison against its real input and reject invalid runs. */
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

const [base,candidate] = process.argv.slice(2);
const original = readFileSync(candidate,'utf8').trim().split('\n').map(line=>JSON.parse(line));
const scratch = mkdtempSync(join(tmpdir(),'benchmark-check-'));
try {
    const path = join(scratch,'candidate.jsonl');
    const changes = [
        [rows=>rows.pop(), /Workload mismatch/],
        [rows=>rows.push(rows[1]), /repeated operation/],
        [rows=>{rows[1].operation='other'}, /Unknown workload/],
        [rows=>{rows[1].count--}, /Unexpected sample count/],
        [rows=>{rows[1].p50++}, /Median mismatch/],
        [rows=>{rows[1].p95++}, /P95 mismatch/],
        [rows=>{rows[1].samplesMs[0]=-1}, /samplesMs/],
        [rows=>{rows[1].samplesMs.pop()}, /samplesMs/]
    ];
    for (const [change,reason] of changes) {
        const rows=structuredClone(original);
        change(rows);
        writeFileSync(path,rows.map(row=>JSON.stringify(row)).join('\n'));
        const result=spawnSync(process.execPath,['scripts/compare-benchmarks.mjs',base,path],{encoding:'utf8'});
        assert.ifError(result.error);
        assert.equal(result.status,1);
        assert.match(result.stderr,reason);
    }
    console.log('Rejected %d corrupted benchmark inputs',changes.length);
} finally {
    rmSync(scratch,{recursive:true,force:true});
}
