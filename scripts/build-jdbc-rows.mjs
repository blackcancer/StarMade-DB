/** Build the optional helper when a JDK is available. The runtime has a cursor fallback. */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
const output = 'dist/native';
mkdirSync(output, { recursive: true });
const build = spawnSync(java, [
    'scripts/CompileJdbcRows.java', '-source', '8', '-target', '8', '-Xlint:-options',
    '-d', output, 'native/StarMadeJdbcRows.java'
], { encoding: 'utf8' });
if (build.status !== 0) {
    rmSync(join(output, 'StarMadeJdbcRows.class'), {force:true});
    console.warn('JDBC row helper unavailable. Using the standard JDBC cursor.', build.stderr?.trim() || build.error?.message || '');
}
