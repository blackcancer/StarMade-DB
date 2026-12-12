/** Keep the generated SDK declarations and optional JDBC reader aligned with tsc watch output. */
import ts from 'typescript';
import { watch } from 'node:fs';
import { spawnSync } from 'node:child_process';

/** Run a build step in a separate process, preserving its diagnostic output. */
function refresh(script) {
    const result = spawnSync(process.execPath, ['scripts/' + script], {stdio:'inherit'});
    if (result.status !== 0) throw new Error('Failed to run ' + script);
}

/** Watch the containing directory so atomic editor replacements are also detected. */
function companion(directory, file, script) {
    let timer;
    watch(directory, (_event, name) => {
        if (name !== file) return;
        clearTimeout(timer);
        timer = setTimeout(() => refresh(script), 100);
    });
    refresh(script);
}

companion('native', 'StarMadeJdbcRows.java', 'build-jdbc-rows.mjs');
companion('src/sdk', 'TableRows.d.ts', 'copy-sdk-types.mjs');
ts.createWatchProgram(ts.createWatchCompilerHost('tsconfig.json', {}, ts.sys));
