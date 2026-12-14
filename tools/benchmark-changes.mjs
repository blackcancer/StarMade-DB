/** Synthetic append-to-callback latency. No game installation or JDBC writer required. */
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, appendFile, rm} from 'node:fs/promises';
import {monitorEventLoopDelay} from 'node:perf_hooks';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {watchChanges} from '../dist/sdk/Changes.js';

const root = await mkdtemp(join(tmpdir(), 'db-change-probe-'));
const base = join(root, 'server-database', 'fixture', 'index');
try {
    await mkdir(base, {recursive:true});
    await writeFile(join(base,'.script'), 'CREATE CACHED TABLE PUBLIC.ENTITIES(UID VARCHAR(128),X INTEGER,ID BIGINT PRIMARY KEY)\n');
    const log = join(base,'.log');
    await writeFile(log, '');
    for (const intervalMs of [20, 250]) {
        const loop = monitorEventLoopDelay({resolution:1});
        let notify;
        const sub = await watchChanges({starmadeDir:root, worldName:'fixture', tables:['ENTITIES'], intervalMs}, event => notify(event));
        try {
            const times = [];
            loop.enable();
            for (let i=0; i<30; i++) {
                await delay((i*37)%intervalMs);
                const seen = new Promise(resolve => { notify = resolve; });
                const before = performance.now();
                const deadline = AbortSignal.timeout(5000);
                await appendFile(log, "INSERT INTO ENTITIES VALUES('ship',3," + i + ")\nCOMMIT\n");
                const event = await Promise.race([seen, new Promise((_,reject) =>
                    deadline.addEventListener('abort', () => reject(Error('Notification timeout')), {once:true}))]);
                times.push(performance.now()-before);
                assert.deepEqual(event,{type:'commit',changes:[{type:'insert',table:'ENTITIES',key:{ID:String(i)}}]});
            }
            times.sort((a,b)=>a-b);
            console.log(JSON.stringify({intervalMs, medianMs:(times[14]+times[15])/2, p95Ms:times[28], loopP99Ms:loop.percentile(99)/1e6}));
        } finally {
            loop.disable();
            sub.close();
            await sub.done;
        }
    }
} finally {
    await rm(root,{recursive:true});
}
