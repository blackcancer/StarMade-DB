/** Compare a grouped PUBLIC catalog with individual metadata and count queries. */
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withDatabase, ControllerClasses as controllers } from 'starmade-db';
import { decoderProvenance } from '../scripts/decoder-provenance.mjs';

decoderProvenance(process.cwd());
const scratch = mkdtempSync(join(tmpdir(), 'sdk-catalog-'));
try {
    cpSync('tests/sandbox', scratch, { recursive:true });
    await withDatabase({starmadeDir:scratch, worldName:'test_world',
        logging:{level:'error',enableConsole:false,enableFile:false}}, async db => {
        const driver = db.manager.getModule('parameterized-query');
        const baseline = async () => {
            const names = await driver.execute("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='PUBLIC' ORDER BY TABLE_NAME");
            const rows = [];
            for (const [name] of names.rows) {
                if (!Object.hasOwn(controllers, name)) continue;
                const result = await driver.execute("SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='PUBLIC' AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",[name]);
                rows.push({name,columns:result.rows.map(([name,type,nullable])=>({name,type,nullable:nullable==='YES'})),total:await db.count(name)});
            }
            return rows;
        };
        const operations = [baseline, () => db.catalog({totals:true})];
        const samples = [[],[]];
        const expected = await baseline();
        assert.equal(expected.length,16);
        for (let i=-2; i<9; i++) {
            for (const j of i%2 ? [1,0] : [0,1]) {
                const report = await db.trace(operations[j]);
                assert.deepEqual(report.value, expected);
                assert.equal(report.queries, j ? 2 : 33);
                if (i>=0) samples[j].push(report.elapsedMs);
            }
        }
        for (const [i,samplesMs] of samples.entries()) {
            const sorted = [...samplesMs].sort((a,b)=>a-b);
            console.log(JSON.stringify({operation:i?'catalog':'individual', samplesMs,p50:sorted[4],p95:sorted[8]}));
        }
    });
} finally { rmSync(scratch,{recursive:true,force:true}); }
process.stdout.write('',()=>process.exit(0));
