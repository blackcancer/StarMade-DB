/** Verify a reviewed GitHub release before repackaging it for GitHub Packages. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const release = JSON.parse(readFileSync(new URL('../.github/release.json', import.meta.url),'utf8'));
const {version,sha256,pathsSha256,decoder} = release;
// Only stable versions may supply the publication workflow's download URL.
assert.match(version,/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/);
assert.equal(version,JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8')).version);
const digest = value=>createHash('sha256').update(value).digest('hex');
const fingerprint = names=>digest([...names].sort().join('\n'));
const archive = process.argv[2];
if (!archive) {
    assert.ok(!version.includes('-'),'Release candidates are for local archive checks only');
    console.log(version);
} else {
    assert.equal(digest(readFileSync(archive)),sha256,'Release checksum mismatch');
    const paths = execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).trimEnd().split('\n').map(path=>{
        assert.match(path,/^package\//);
        assert.ok(!path.split('/').includes('..'));
        return path.slice(8);
    });
    assert.equal(fingerprint(paths),pathsSha256,'Unreviewed release paths');
    const read = path=>JSON.parse(execFileSync('tar',['-xOzf',archive,'package/'+path],{encoding:'utf8'}));
    assert.equal(read('package.json').name,'starmade-db');
    assert.equal(read('package.json').version,version);
    assert.equal(read('node_modules/starmade-decoder/package.json').version,decoder);
    if (process.argv[3]) {
        const [pack] = JSON.parse(readFileSync(process.argv[3],'utf8'));
        assert.equal(pack.name,'@blackcancer/starmade-db');
        assert.equal(pack.version,version);
        assert.equal(fingerprint(pack.files.map(file=>file.path)),pathsSha256,'Repacked file list changed');
    }
    console.log('Verified release',version,'Decoder',decoder,'files',paths.length);
}
