/** Check installed-style command exit codes and diagnostics before world access. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const manifest = JSON.parse(readFileSync('package.json','utf8'));
const program = manifest.bin['starmade-db'];

/** Capture each stream separately, rejecting native crashes and hung processes. */
function invoke(args, status) {
    const result = spawnSync(process.execPath,[program,...args],{encoding:'utf8',timeout:15000});
    assert.ifError(result.error);
    assert.equal(result.status,status,JSON.stringify({args,error:result.error,stderr:result.stderr}));
    if (status === 0) assert.equal(result.stderr,'');
    else {
        assert.equal(result.stdout,'');
        assert.match(result.stderr,/--help/);
    }
    return result.stdout.trim();
}

assert.equal(invoke(['--version'],0),manifest.version);
const help = invoke(['--help'],0).split('\n');
const commands = ['doctor','worlds','schema','explore','entity','binary','tables','describe','select','page','export'];
assert.equal(help.length,commands.length);
for (const name of commands) {
    const line=invoke([name,'--help'],0);
    assert.ok(line.startsWith('starmade-db '+name+' '));
    assert.ok(help.includes(line));
}
for (const args of [
    ['doctor','.','--unknown'], ['doctor','--deep','fixture'], ['doctor','.','fixture','--deep','extra'],
    ['explore','.','fixture','90071992547409930x'], ['binary','.','fixture','FLEETS.COMMAND','42','unknown'],
    ['entity','.','fixture','1','path','extra'], ['select','.','fixture','ENTITIES','NAME','--unsafe']
]) invoke(args,1);
console.log('Checked version, all command help screens and invalid invocation exit codes.');
