/** @fileoverview CLI for installation checks, schema inspection and read-only exploration. */
import { createRequire } from 'node:module';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { detectAvailableWorlds } from '../core/utils.js';
import { createTestWorld } from './TestWorld.js';
import { rowId } from '../core/RowId.js';
import { doctor } from './Doctor.js';
import { explainColumn, binaryColumn, tableColumn, tableSchema, type TableName, type BinaryField, type TableColumn } from './Catalog.js';
import { withDatabase } from './StarMadeDB.js';

/** Supported commands, positional argument counts and usage. */
const commands = new Map<string,[number,number,string]>([
    ['doctor',[2,2,'<directory> <world> [--deep|--benchmark]']],
    ['worlds',[1,2,'<directory> [--summary]']],
    ['schema',[2,4,'explain <TABLE.COLUMN> | diff <directory> <world> <TABLE>']],
    ['explore',[3,3,'<directory> <world> <fleet-id>']],
    ['entity',[3,4,'<directory> <world> <entity-id> [document-path]']],
    ['binary',[4,5,'<directory> <world> <TABLE.COLUMN> <id> [current|legacy-sdk|--metadata|--hex|--paths=commandType,args.0.kind]']],
    ['tables',[2,2,'<directory> <world>']],
    ['describe',[3,3,'<directory> <world> <TABLE>']],
    ['select',[4,5,'<directory> <world> <TABLE> <columns> [limit]']],
    ['page',[4,6,'<directory> <world> <TABLE> <columns> [limit] [cursor]']],
    ['export',[4,5,'<directory> <world> <TABLE> <columns> [page-size]']]
]);

/** Keep CLI stdout reserved for command output. */
const quiet = { level: 'error', enableConsole: false, enableFile: false } as const;

/** Serialize exact integers and collection values without losing content. */
function encode(_key: string, item: unknown) {
    if (typeof item === 'bigint') return item.toString();
    if (item instanceof Map) return [...item];
    return item;
}

/** Return bounded scalar values from own data properties, without evaluating getters. */
function selectPaths(decoded:unknown,paths:string[]) {
    return paths.map(path=>{
        let value=decoded;
        for(const key of path.split('.')){
            const descriptor=Object.getOwnPropertyDescriptor(Object(value),key);
            if(!descriptor || !('value' in descriptor))return {path,state:'missing'};
            value=descriptor.value;
        }
        if(value===null)return {path,state:'null'};
        if(typeof value==='object')return {path,state:'omitted'};
        if(typeof value==='string' && value.length>256)
            return {path,state:'truncated',value:value.slice(0,256),omitted:value.length-256};
        return {path,state:'value',value};
    });
}

/** Run a command and return 0 for success, 1 for failure or 2 for schema drift. */
export async function runCLI(input: readonly string[]): Promise<number> {
    const json = input.at(-1) === '--json';
    let args = json ? input.slice(0,-1) : input;
    const [command, first, second, third, fourth, profile, cursor] = args;
    const print = (data: unknown, write = console.log) => write(JSON.stringify(
        json ? {version:1,command,data} : data, encode, json || command === 'export' ? 0 : 2));
    try {
        if (command === '--version' && args.length === 1) {
            console.log(createRequire(import.meta.url)('../../package.json').version);
            return 0;
        }
        const spec = commands.get(command);
        if (command === '--help' && args.length === 1) {
            console.log([...commands].map(([key,[,,usage]])=>'starmade-db '+key+' '+usage+' [--json]').join('\n'));
            return 0;
        }
        if (!spec) throw new Error();
        if (first === '--help' && args.length === 2) {
            console.log('starmade-db '+command+' '+spec[2]+' [--json]');
            return 0;
        }
        const selection=command==='binary' && profile?.startsWith('--paths=') ? profile.slice(8).split(',') : undefined;
        if(selection && (selection.length>32 || selection.some(path=>path.length>256 || !/^\w+(?:\.\w+)*$/.test(path))))
            throw new Error();
        const deep = command === 'doctor' && third === '--deep';
        const benchmark=command==='doctor' && third==='--benchmark';
        if (deep || benchmark) args = args.slice(0,-1);
        if (args.length <= spec[0] || args.length > spec[1]+1 ||
            args.some((arg,i) => !arg || (arg.startsWith('--') &&
                !(command==='worlds' && i===2 && arg==='--summary') &&
                !(command === 'binary' && i === 5 && (selection || ['--metadata','--hex'].includes(arg)))))) throw new Error();
        if (command === 'worlds') {
            if(second!==undefined && second!=='--summary')throw new Error();
            const worlds=(await detectAvailableWorlds(first)).sort();
            if(second){
                const drivers=[['HSQLDB_JAR',process.env.HSQLDB_JAR],['cwd/src',resolve('src/lib/hsqldb.jar')],
                    ['cwd',resolve('lib/hsqldb.jar')],['package',fileURLToPath(new URL('../lib/hsqldb.jar',import.meta.url))]]
                    .map(([source,path])=>({source,path:path && resolve(path),available:Boolean(path && existsSync(path))}));
                print({directory:resolve(first),worlds,drivers,selected:drivers.find(driver=>driver.available)?.source??null,
                    javaSource:process.env.JAVA_HOME?'JAVA_HOME':'PATH'});
            }else print(worlds);
            return 0;
        }
        if (command === 'doctor') {
            if(benchmark){
                const fixture=await createTestWorld();
                try{
                    print(await withDatabase({...fixture.config,benchmarkStartup:true},async db=>db.startupReport()));
                }finally{await fixture.close();}
                return 0;
            }
            const checks = await doctor(first, second);
            if (deep) {
                let guidance='Set HSQLDB_JAR to a readable driver archive';
                try {
                    const path = checks.find(check=>check.name==='hsqldb-jar')!.detail;
                    const detail = createHash('sha256').update(await readFile(path)).digest('hex');
                    checks.push({name:'driver-sha256',ok:true,required:true,detail});
                    guidance='Check the JVM shared library path and rebuild the Java bridge for this Node ABI';
                    const world = await createTestWorld();
                    try {
                        await withDatabase(world.config,async db=>{
                            const connection = db.queries.getConnectionManager()!;
                            const lease = await connection.getConnection();
                            try {
                                guidance='Rebuild the JDBC row helper and restart Java to reload its class';
                                const result = await lease.execute('SELECT 7 AS PROBE FROM (VALUES(0)) AS T(X)',[],{batchRows:true,explainReader:true});
                                if (result.rows[0][0] !== 7 || result.reader !== 'block') throw new Error();
                            } finally {await connection.releaseConnection(lease);}
                        });
                    } finally {await world.close();}
                    const java = createRequire(import.meta.url)('java');
                    const loaded = await java.callStaticMethodPromise('StarMadeJdbcRows','driverPath');
                    const digest = createHash('sha256').update(await readFile(loaded)).digest('hex');
                    checks.push({name:'loaded-driver-sha256',ok:digest===detail,required:true,detail:digest});
                    checks.push({name:'jdbc-probe',ok:true,required:true,detail:'Disposable JDBC read passed'});
                } catch {
                    checks.push({name:'jdbc-probe',ok:false,required:true,detail:guidance});
                }
            }
            print(checks);
            return checks.some(check => check.required && !check.ok) ? 1 : 0;
        }
        if (command === 'schema') {
            if (first === 'explain' && args.length === 3) {
                const [table,column,extra] = second.split('.');
                if (extra !== undefined) throw new Error();
                print(explainColumn(table as TableName, column));
                return 0;
            }
            if (first !== 'diff' || args.length !== 5) throw new Error();
            tableSchema(fourth as TableName);
            const changes = await withDatabase({ starmadeDir:second, worldName:third, logging:quiet },db=>db.schemaDiff(fourth as TableName));
            print(changes);
            return changes.length ? 2 : 0;
        }
        const config = {starmadeDir:first, worldName:second, logging:quiet};
        if (command === 'explore') {
            const id = rowId(third);
            const view = await withDatabase(config, async db => (await db.findFleets([id], { include: ['members.entity'] }))[0]);
            print({ view, example: `await db.findFleets([${JSON.stringify(id)}], { include: ['members.entity'] })` });
            return 0;
        }
        if (command === 'binary') {
            const field = third as BinaryField;
            binaryColumn(field);
            const id = rowId(fourth);
            if (profile === '--metadata' || profile === '--hex') {
                const [value] = await withDatabase(config,db=>db.binaryCells(field,[id],{mode:profile === '--hex'?'bytes':'metadata'}));
                if (!value || 'size' in value) print(value);
                else print(value.bytes === null ? {hex:null} : {hex:value.bytes.subarray(0,128).toString('hex'),
                    omittedBytes:Math.max(0,value.bytes.length-128)});
                return 0;
            }
            if (!selection && profile !== undefined && profile !== 'current' && profile !== 'legacy-sdk') throw new Error();
            const cell = await withDatabase(config,db=>db.readBinaryCell(field,id,selection?'current':profile as 'current'|'legacy-sdk'|undefined));
            if (!cell?.inspection) print(json ? {state:cell ? 'null' : 'missing'} : null);
            else if (!cell.inspection.ok) {
                print({ revision:cell.revision, diagnostic:cell.inspection.diagnostic },console.error);
                return 1;
            } else if(selection)print({revision:cell.revision,paths:selectPaths(cell.inspection.decoded,selection)});
            else print({ revision:cell.revision, hex:cell.bytes.toString('hex'), decoded:cell.inspection.decoded });
            return 0;
        }
        if (command === 'entity') {
            const id = rowId(third);
            const view = await withDatabase(config,db=>db.inspectEntity(id, fourth ? {source:fourth} : undefined));
            if (view?.resource?.ok === false) {
                print({diagnostic:view.resource.diagnostic},console.error);
                return 1;
            }
            print(view?.resource?.kind === 'document' ? {entity:view.entity, resource:{
                format:view.resource.value.format, document:view.resource.value.document
            }} : view);
            return 0;
        }
        if (command === 'tables') {
            print(await withDatabase(config,async db=>(await db.catalog()).map(entry=>entry.name)));
            return 0;
        }
        const table = third as TableName;
        tableSchema(table);
        if (command === 'describe') {
            print(await withDatabase(config,async db=>(await db.catalog()).find(entry=>entry.name===table) ?? null));
            return 0;
        }
        const columns = fourth.split(',').map(name=>tableColumn(table,name).name as TableColumn<TableName>);
        const limit = Number(profile ?? 100);
        if (new Set(columns).size !== columns.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error();
        await withDatabase(config,async db=>{
            if (command === 'select') print(await db.select(table,columns,{limit}));
            else if (command === 'page') print(await db.page(table,columns,{limit,cursor}));
            else for await (const row of db.iterate(table,columns,{limit})) print(row);
        });
        return 0;
    } catch {
        console.error('SDK command failed. Check arguments with --help and the installation with doctor.');
        return 1;
    }
}
