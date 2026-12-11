/** @fileoverview Installation diagnostics usable before loading the native JDBC bridge. */
import { accessSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { delimiter, join } from 'node:path';
import { detectAvailableWorlds } from '../core/utils.js';

/** One actionable installation check. */
export interface DoctorCheck {
    /** Stable check name. */
    name: string;
    /** Whether the prerequisite is available. */
    ok: boolean;
    /** Remediation or status message. */
    detail: string;
    /** Whether this check prevents JDBC use. */
    required: boolean;
}

/** Test Java, the native bridge, the driver, the optional reader and the requested world. */
export async function doctor(starmadeDir: string, worldName: string): Promise<DoctorCheck[]> {
    const checks: DoctorCheck[] = [];
    const javaDirs = process.env.JAVA_HOME
        ? [join(process.env.JAVA_HOME, 'bin')]
        : (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    const javaName = process.platform === 'win32' ? 'java.exe' : 'java';
    const java = javaDirs.find(directory => {
        try {
            accessSync(join(directory, javaName), constants.X_OK);
            return true;
        } catch { return false; }
    });
    checks.push({ name: 'java', ok: java !== undefined,
        detail: java ? 'Java executable found' : 'Install Java or correct JAVA_HOME', required: true });
    try {
        createRequire(import.meta.url)('nodejs-jdbc');
        checks.push({ name: 'jdbc-bridge', ok: true, detail: 'Native JDBC bridge loads', required: true });
    } catch {
        checks.push({ name: 'jdbc-bridge', ok: false,
            detail: 'Check the native java dependency and add the JDK server library directory to the loader path (libjvm)', required: true });
    }
    const paths = [process.env.HSQLDB_JAR, join(starmadeDir, 'lib', 'hsqldb.jar'), join(process.cwd(), 'lib', 'hsqldb.jar')];
    const driver = paths.find(path => path && existsSync(path));
    checks.push({ name: 'hsqldb-jar', ok: Boolean(driver),
        detail: driver ?? 'Set HSQLDB_JAR to the driver matching the world', required: true });
    const worlds = await detectAvailableWorlds(starmadeDir);
    checks.push({ name: 'world', ok: worlds.includes(worldName),
        detail: worlds.includes(worldName) ? 'World files found' : 'Set the StarMade directory and a valid world name', required: true });
    const nativeReader = existsSync(fileURLToPath(new URL('../../dist/native/StarMadeJdbcRows.class', import.meta.url)));
    checks.push({ name: 'row-reader', ok: nativeReader,
        detail: nativeReader ? 'Optional reader artifact found' : 'Build with a JDK to enable JVM row blocks', required: false });
    return checks;
}
