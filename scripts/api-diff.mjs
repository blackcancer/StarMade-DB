/** Compare the checked-out API reference and high-impact contracts to a local release ref. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const base = process.argv[2] ?? 'v2.1.0';
assert.match(base,/^(?:v\d+\.\d+\.\d+|[a-f0-9]{7,40})$/);

/** Read only known repository files. A missing baseline must fail the comparison. */
function read(ref, file) {
    return (ref ? execFileSync('git',['show',ref+':'+file],{encoding:'utf8',maxBuffer:16*1024*1024})
        : readFileSync(file,'utf8')).replaceAll('\r','');
}

/** Normalize whitespace, dropping volatile document line anchors. */
function fingerprint(value) {
    return createHash('sha256').update(value.replace(/\s+/g,' ').trim()).digest('hex');
}

/** Capture public declarations, package entry points, error strings and manager defaults. */
function snapshot(ref) {
    const data = new Map();
    const reference = read(ref,'docs/api/reference.md');
    for (const section of reference.split(/^## /m).slice(1)) {
        const file = section.split('\n')[0];
        for (const entry of section.split(/^### /m).slice(1)) {
            const signature = entry.split('```typescript\n')[1]?.split('\n```')[0];
            if (signature) data.set(file+':'+entry.split('\n')[0], fingerprint(signature));
        }
    }
    const manifest = JSON.parse(read(ref,'package.json'));
    for (const [key,value] of Object.entries(manifest.exports)) data.set('export:'+key,fingerprint(JSON.stringify(value)));
    const defaults = read(ref,'src/core/HSQLManager.ts').match(/export const DEFAULT_CONFIG:[\s\S]*?^};/m);
    assert.ok(defaults);
    data.set('manager defaults', fingerprint(defaults[0]));
    for (const [,code] of read(ref,'src/core/errors.ts').matchAll(/['"]([A-Z][A-Z_]{3,})['"]/g)) data.set('error literal:'+code,code);
    for (const file of ['src/core/index.ts','src/sdk/index.ts']) {
        const exports = read(ref,file).match(/^export [\s\S]*?;/gm);
        data.set('barrel:'+file,fingerprint(exports.join('\n')));
    }
    assert.ok(data.size > 100);
    return data;
}

const old = snapshot(base);
const current = snapshot();
const changes = {base, added:[], removed:[], changed:[]};
for (const name of [...new Set([...old.keys(),...current.keys()])].sort()) {
    if (!old.has(name)) changes.added.push(name);
    else if (!current.has(name)) changes.removed.push(name);
    else if (old.get(name) !== current.get(name)) changes.changed.push(name);
}
console.log(JSON.stringify(changes,null,2));
