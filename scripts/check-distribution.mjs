/** Verify release metadata and keep game material out of Git and npm. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
const manifest = readJSON('package.json');
const companion = readJSON('mod/mod.json');
assert.equal(companion.client_mod, false, 'The monitoring companion must never be a client mod');
assert.equal(companion.server_mod, true, 'The monitoring companion requires a dedicated server');
const lock = readJSON('package-lock.json');
assert.equal(lock.version, manifest.version, 'Root lockfile version');
assert.equal(lock.packages[''].version, manifest.version, 'Root locked package version');
assert.equal(lock.packages[''].engines.node, manifest.engines.node, 'Locked Node requirement');
const tarPackages=Object.entries(lock.packages).filter(([path])=>path.endsWith('/node_modules/tar') || path==='node_modules/tar');
assert.ok(tarPackages.length>0, 'Expected the node-gyp archive dependency');
for (const [path,entry] of tarPackages) assert.equal(entry.version,manifest.overrides.tar,path);
if (process.env.GITHUB_REF_TYPE === 'tag') {
    assert.equal(process.env.GITHUB_REF_NAME, `v${manifest.version}`, 'Release tag version');
}

const repository = 'https://github.com/blackcancer/StarMade-DB';
assert.equal(manifest.repository.url, repository + '.git');
assert.equal(manifest.bugs.url, repository + '/issues');
assert.equal(manifest.homepage, repository + '#readme');

const javaSources = new Set(['native/StarMadeJdbcRows.java', 'scripts/CompileJdbcRows.java', 'mod/Signals.java', 'mod/VerifySignals.java']);
const gamePaths = /(?:^|\/)(?:starmade[ _-]+src|star-made[ _-]+src|org\/schema|com\/bulletphysics)(?:\/|$)/i;
const gameFiles = /\.(?:jar|zip|tgz|gz|class|ent|smd[0-3]|sment|smbp[hlm]|smbmm|smskin)$/i;

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const rejected = tracked.filter(path => gamePaths.test(path) || gameFiles.test(path) ||
    (/\.java$/i.test(path) && !javaSources.has(path)));
assert.deepEqual(rejected, [], 'Proprietary paths, game files and unexpected Java sources in Git');
// Only these complete import lines may reference the locally supplied game API.
const commonTypes = ['controller.Ship', 'controller.SegmentController', 'data.player.PlayerState'];
const gameImports = new Map([
    ['mod/Signals.java', [...commonTypes, 'controller.elements.jumpdrive.JumpDriveElementManager']],
    ['mod/VerifySignals.java', [...commonTypes, 'controller.rails.RailRelation', 'data.SegmentPiece']]
]);
for (const path of javaSources) {
    assert.ok(tracked.includes(path), `Expected repository-owned Java source ${path}`);
    const source = readFileSync(path, 'utf8');
    const allowed = new Set((gameImports.get(path) ?? []).map(type => `import org.schema.game.common.${type};`));
    const body = source.split(/\r?\n/).filter(line => !allowed.has(line)).join('\n');
    if (gameImports.has(path)) assert.deepEqual(body.match(/^\s*package\s+[^;]+;/gm)?.map(line => line.trim()),
        ['package net.initsysrev.db;'], 'Unexpected companion package');
    assert.doesNotMatch(body, /(?:\borg\.schema\.|\bcom\.bulletphysics\.|\b(?:CFR|JD-Core|FernFlower)\b)/i,
        `Possible game source in ${path}`);
}

if (process.argv[2]) {
    const [pack] = readJSON(process.argv[2]);
    assert.equal(pack.version, manifest.version, 'npm package version');
    const files = pack.files.map(entry => entry.path);
    const rejected = files.filter(path => gamePaths.test(path) || /\.java$/i.test(path) ||
        (gameFiles.test(path) && path !== 'dist/native/StarMadeJdbcRows.class'));
    assert.deepEqual(rejected, [], 'Proprietary paths or unexpected sources and binaries in npm');
    for (const path of ['dist/core/index.js', 'dist/core/index.d.ts', 'dist/sdk/Doctor.js', 'dist/sdk/Doctor.d.ts', 'dist/native/StarMadeJdbcRows.class',
        'scripts/starmade-db.mjs', 'scripts/read-worker.mjs', 'dist/sdk/ReadWorker.js', 'dist/sdk/Changes.js', 'dist/sdk/LiveWorld.js', 'dist/sdk/LiveWorld.d.ts', 'dist/sdk/Journal.js', 'docs/SDK.md', 'docs/api/reference.md', 'docs/api/internal.md']) {
        assert.ok(files.includes(path), `Missing npm package file ${path}`);
    }
    console.log(`Verified ${files.length} npm package files.`);
}
console.log(`Verified ${tracked.length} tracked files and version ${manifest.version}.`);

// Require an explicit monitoring decision for every SDK table and companion topic.
const guide = readFileSync('docs/SDK.md', 'utf8');
const java = readFileSync('mod/Signals.java', 'utf8');
const models = readFileSync('src/tables/index.ts', 'utf8').split('export const ModelClasses = {')[1].split('} as const')[0];
const names = (text, pattern) => [...new Set([...text.matchAll(pattern)].map(match => match[1]))].sort();
const matrix = guide.split('### Monitoring coverage')[1].split('### Server event catalog')[0];
const catalog = guide.split('### Server event catalog')[1].split('\n## ')[0];
const topics = names(java, /(?:observe\(\w+\.class,|record\()\s*"([a-z]+\.[a-zA-Z]+)"/g);
const tables = names(models, /^\s*([A-Z_]+):/gm);
assert.ok(topics.length && tables.length);
assert.deepEqual(names(matrix, /`([A-Z_]+)`/g), tables, 'Document monitoring limitations for each SDK model');
assert.deepEqual(names(catalog, /`([a-z]+\.[a-zA-Z]+)`/g), topics, 'Document each StarLoader event');
console.log(`Checked ${tables.length} monitoring entries and ${topics.length} topics.`);
