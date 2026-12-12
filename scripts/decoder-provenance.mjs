/** Report the installed dependency and compare linked checkouts with the CI pin. */
import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Inspect the selected benchmark root rather than the calling process's dependencies. */
export function decoderProvenance(root) {
    const path = join(root, 'node_modules/starmade-decoder');
    const linked = lstatSync(path).isSymbolicLink();
    const directory = realpathSync(path);
    const {version, gitHead} = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const workflow = readFileSync(new URL('../.github/workflows/validate.yml', import.meta.url), 'utf8');
    const pin = /repository: blackcancer\/StarMade-Decoder\s+ref: ([a-f0-9]{40})/.exec(workflow)?.[1];
    const revision = linked ? spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: directory, encoding: 'utf8'
    }).stdout?.trim() : gitHead;
    const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url),'utf8'));
    const expected = lock.packages['../StarMade-Decoder'].version;
    const changes = linked ? spawnSync('git', ['status','--porcelain','--','src','scripts','native','bin',
        'package.json','package-lock.json','tsconfig.json'], {cwd:directory,encoding:'utf8'}) : null;
    const clean = changes ? changes.status === 0 && changes.stdout.trim() === '' : null;
    const record = {version, expected, clean, mode: linked ? 'linked' : 'installed', revision: revision || null, pin, matches: !!pin && revision === pin && version === expected && clean !== false};
    console.error(JSON.stringify({decoder: record}));
    if (!record.matches) {
        throw new Error('Check Decoder version, revision and local build inputs before benchmarking');
    }
    return record;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) decoderProvenance(process.cwd());
