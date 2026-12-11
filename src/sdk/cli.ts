/** @fileoverview CLI for installation checks, schema inspection and read-only exploration. */
import { doctor } from './Doctor.js';
import { explainColumn, type TableName, type BinaryField } from './Catalog.js';
import { withDatabase } from './StarMadeDB.js';

/** Supported CLI routes and their arguments. */
const usage = [
    'starmade-db doctor <directory> <world>',
    'starmade-db schema explain <TABLE.COLUMN>',
    'starmade-db schema diff <directory> <world> <TABLE>',
    'starmade-db explore <directory> <world> <fleet-id>',
    'starmade-db entity <directory> <world> <entity-id> [document-path]',
    'starmade-db binary <directory> <world> <TABLE.COLUMN> <id> [current|legacy-sdk]'
].join('\n');

/** Keep CLI stdout reserved for command output. */
const quiet = { level: 'error', enableConsole: false, enableFile: false } as const;

/** Serialize exact integers and collection values without losing content. */
function printJSON(value: unknown, write = console.log): void {
    write(JSON.stringify(value, (_key, item) => {
        if (typeof item === 'bigint') return item.toString();
        if (item instanceof Map) return [...item];
        return item;
    }, 2));
}

/** Run a command and return its documented exit code, including 2 for detected drift. */
export async function runCLI(args: readonly string[]): Promise<number> {
    const [command, first, second, third, fourth, profile] = args;
    try {
        if (command === 'doctor' && first && second) {
            const checks = await doctor(first, second);
            printJSON(checks);
            return checks.some(check => check.required && !check.ok) ? 1 : 0;
        }
        if (command === 'schema' && first === 'explain' && second) {
            const [table, column] = second.split('.');
            printJSON(explainColumn(table as TableName, column));
            return 0;
        }
        if (command === 'schema' && first === 'diff' && second && third && fourth) {
            const changes = await withDatabase({ starmadeDir: second, worldName: third, logging: quiet }, db => db.schemaDiff(fourth as TableName));
            printJSON(changes);
            return changes.length ? 2 : 0;
        }
        if (command === 'explore' && first && second && third) {
            const view = await withDatabase({ starmadeDir: first, worldName: second, logging: quiet }, async db =>
                (await db.findFleets([third], { include: ['members.entity'] }))[0]);
            printJSON({ view, example: `await db.findFleets([${JSON.stringify(third)}], { include: ['members.entity'] })` });
            return 0;
        }
        if (command === 'binary' && first && second && third && fourth &&
            (profile === undefined || profile === 'current' || profile === 'legacy-sdk')) {
            const cell = await withDatabase({ starmadeDir: first, worldName: second, logging: quiet }, db =>
                db.readBinaryCell(third as BinaryField, fourth, profile));
            if (!cell?.inspection) printJSON(null);
            else if (!cell.inspection.ok) {
                printJSON({ revision: cell.revision, diagnostic: cell.inspection.diagnostic }, console.error);
                return 1;
            } else printJSON({ revision: cell.revision, hex: cell.bytes.toString('hex'), decoded: cell.inspection.decoded });
            return 0;
        }
        if (command === 'entity' && first && second && third) {
            const view = await withDatabase({ starmadeDir: first, worldName: second, logging: quiet }, db =>
                db.inspectEntity(third, fourth ? { source: fourth } : undefined));
            if (view?.resource?.ok === false) {
                printJSON({ entity: view.entity, diagnostic: view.resource.diagnostic }, console.error);
                return 1;
            }
            printJSON(view?.resource?.kind === 'document' ? { entity: view.entity, resource: {
                format: view.resource.value.format, document: view.resource.value.document
            } } : view);
            return 0;
        }
        console.log(usage);
        return command === '--help' ? 0 : 1;
    } catch (error) {
        console.error(error instanceof Error ? error.message.split('\n')[0] : 'SDK command failed');
        return 1;
    }
}
