/** @fileoverview Scoped database access, typed queries and fleet navigation. */
import type {indexEntityFiles} from './EntityFiles.js';
import type {EntityDocumentResource} from './EntityInspector.js';
import { EFFECT_UIDS } from '../tables/effects/EffectsModel.js';
import { writeSession, type WriteSession } from './WriteSession.js';
import {scope,checkPolicy,type ReadPolicy} from '../core/CacheScope.js';
import {ProfileCache,collectProfile,profileBudget,type ProfileOptions} from './Profile.js';
import { retryRead } from './Operations.js';
import { snapshotLookup } from './SnapshotLookup.js';
import { collectSchema } from './SchemaSnapshot.js';
import { rowId, type RowId } from '../core/RowId.js';
export type { RowId } from '../core/RowId.js';
import { performance } from 'node:perf_hooks';
import type { TransactionManager } from '../core/modules/transactions/TransactionManager.js';
import { tryInspectBinary } from './Preview.js';
import { documentRevision, DecodeError, type DatabaseProfile } from 'starmade-decoder';
import {managerOptions,type SDKConfiguration,type StartupReport} from './Startup.js';
import { HSQLManager } from '../core/HSQLManager.js';
import { QueryExecutor } from '../core/modules/query/QueryExecutor.js';
import type { ParameterizedQuery } from '../core/modules/query/ParameterizedQuery.js';
import { ConfigurationError, ConflictError, ValidationError, HSQLDBError, QueryExecutionError } from '../core/errors.js';
import { ControllerClasses, FleetMembersModel, type EntitiesModel, type FleetsModel } from '../tables/index.js';
import { binaryColumn, compareColumns, tableColumn, tableSchema, type BinaryField, type TableName, type TableColumn } from './Catalog.js';
import { snapshotBinaryCell, type BinaryCell, type BinaryModes, type PreparedBinaryEdit } from './BinaryCell.js';
import { decoderErrorLocation, type SDKDecodeDiagnostic } from './Diagnostics.js';
import { entityColumns, inspectEntityResource, type EntityInspection, type EntityResource } from './EntityInspector.js';
import { encodeExportRow, type ExportOptions } from './Export.js';
import { pageIdentity, pageOrder, seek, type PageOptions } from './Paging.js';
import { compileFilter, type Filter } from './Filters.js';
import type { TableRows } from './TableRows.js';

/** Values accepted by the equality filter for each column. */
export type EqualityFilters<T extends TableName> = Partial<{ [K in keyof TableRows[T]]: TableRows[T][K] } >;

/** Typed projection and optional selection criteria. */
export interface SelectOptions<T extends TableName> {
    /** Equality filters applied together. Null uses IS NULL. */
    where?: EqualityFilters<T>;
    /** Optional grouped predicate combined with equality filters using AND. */
    filter?: Filter<T>;
    /** Column to order by. */
    orderBy?: TableColumn<T>;
    /** Order direction. */
    direction?: 'ASC' | 'DESC';
    /** Maximum returned rows, from 1 to 1000. */
    limit?: number;
}

/** Query diagnostics that expose timings and counts without SQL or bound values. */
export interface SDKQueryDiagnostic {
    /** Elapsed time including validation and pool acquisition. */
    elapsedMs: number;
    /** Time spent in the driver, including row conversion. */
    jdbcMs: number;
    /** Time spent acquiring a JDBC connection. */
    poolMs: number;
    /** Rows returned. */
    rowCount: number;
    /** Whether the parameterized path used a cached result. */
    fromCache: boolean;
}

/** Stable error fields suitable for a developer tool. */
export interface SDKErrorInfo extends Omit<SDKDecodeDiagnostic, 'code'> {
    /** Caller-supplied step name. */
    step: string;
    /** SDK or decoder error code. */
    code: string;
    /** SQLSTATE if supplied by the error. */
    sqlState?: string;
}

/** Extract safe error details without exposing SQL, bound values or stack traces. */
export function describeSDKError(error: unknown, step: string): SDKErrorInfo {
    if (error instanceof DecodeError) return { step, ...decoderErrorLocation(error) };
    const code = error instanceof HSQLDBError ? error.code
        : error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'UNKNOWN';
    return { step, code, sqlState: error instanceof QueryExecutionError ? error.sqlState : undefined };
}

/** A fleet member and its optionally loaded entity. */
export interface FleetMemberView {
    /** Fleet membership record. */
    member: FleetMembersModel;
    /** Unloaded when omitted, null when the entity is absent. */
    entity?: EntitiesModel | null;
}

/** A fleet with optionally loaded members. */
export interface FleetView {
    /** Fleet record. */
    fleet: FleetsModel;
    /** Unloaded when omitted, empty when the fleet has no members. */
    members?: FleetMemberView[];
}

/** Follow-up options for fleet relation loading. */
export interface FleetLoadOptions {
    /** Include memberships and optionally follow them to their entities. */
    include?: readonly ('members' | 'members.entity')[];
}

/** Controllers initialized by the facade. */
export type SDKControllers = { [K in TableName]: InstanceType<typeof ControllerClasses[K]> };

/** Signed sector coordinates used for grouped spatial lookups. */
export type SectorPoint = {x:number;y:number;z:number};

/** A connected StarMade world with scoped lifetime and typed read helpers. */
export class StarMadeDB {
    /** Cache of controller initialization promises, scoped to this world. */
    private readonly initialized = new Map<TableName, Promise<SDKControllers[TableName]>>();

    /** Construct a facade over an initialized manager. */
    private constructor(
        /** Underlying manager for existing module access. */
        public readonly manager: HSQLManager,
        /** Registered query executor for existing query and cursor APIs. */
        public readonly queries: QueryExecutor,
        /** Parameterized module used for typed reads. */
        private readonly parameterized: ParameterizedQuery
    ) {}

    /** Open a world. Existing connection defaults apply, including read-only access. */
    public static async open(config: SDKConfiguration): Promise<StarMadeDB> {
        const started=performance.now();
        const manager = new HSQLManager(managerOptions(config));
        try {
            await manager.initialize();
            const parameterized = manager.getModule<ParameterizedQuery>('parameterized-query');
            if (!parameterized) throw new ConfigurationError('SDK requires parameterized queries');
            const queries = new QueryExecutor();
            await queries.initialize(manager);
            manager.registerModule(queries);
            const db=new StarMadeDB(manager, queries, parameterized);
            if(config.benchmarkStartup){
                const ready=performance.now();
                await parameterized.execute('SELECT 1 FROM (VALUES(0)) AS T(X)',[]);
                db.startup=Object.freeze({...manager.startupTimings,...queries.getConnectionManager()!.startupTimings,
                    readyMs:ready-started,firstQueryMs:performance.now()-ready});
            }
            return db;
        } catch (error) {
            await manager.destroy();
            throw error;
        }
    }

    /** Immutable timings retained only when explicitly requested. */
    private startup?:Readonly<StartupReport>;

    /** Retrieve anonymous timings without executing another statement. */
    public startupReport(){return this.startup;}

    /** Suggest a limit from peak lease pressure without changing the pool. */
    public recommendPoolConfig(){
        const pool=this.queries.getConnectionManager()!;
        const {reservedConnections}=pool.getPoolDebugInfo();
        const waiting=pool.queueDepth;
        return {reservedConnections,waiting,poolSingleConnection:true,peakDemand:pool.peakDemand,maxConcurrentConnections:Math.max(1,Math.min(3,pool.peakDemand))};
    }

    /** Close the world even when a callback fails. */
    public static async withDatabase<T>(config: SDKConfiguration, run: (db: StarMadeDB) => Promise<T>): Promise<T> {
        const db = await StarMadeDB.open(config);
        let result:T;
        try {result=await run(db);}
        catch(error){
            await db.close().catch(()=>{});
            throw error;
        }
        await db.close();
        return result;
    }

    /** Stop pool admission and report overdue borrowers. Call close after resolving remaining work. */
    public drain(graceMs:number) {
        return this.queries.getConnectionManager()!.drain(graceMs);
    }

    /** Shared teardown barrier, set synchronously when closure begins. */
    private closing?: Promise<void>;

    /** Settle pending controllers and release the pool exactly once. */
    public close(): Promise<void> {
        return this.closing ??= Promise.allSettled(this.initialized.values()).then(async results => {
            for (const result of results) {
                if (result.status === 'fulfilled') result.value.detach();
            }
            this.initialized.clear();
            await this.manager.destroy();
        });
    }

    /** Count positional queries inside an awaited operation and reject excess statements before execution. */
    public async trace<T>(task: () => Promise<T>, budget?: number) {
        const report = await this.parameterized.traces.run(task, budget);
        const pool = this.parameterized.getConnectionManager()!;
        return { ...report, poolUtilization: pool.getStats().poolUtilization, queueDepth: pool.queueDepth };
    }

    /** Get the existing typed controller for a table, initializing it on first use. */
    public async controller<T extends TableName>(table: T): Promise<SDKControllers[T]> {
        tableSchema(table);
        if (this.closing) throw new ConfigurationError('Database closed');
        let pending = this.initialized.get(table);
        if (!pending) {
            const controller = new ControllerClasses[table]();
            pending = controller.initialize(this.manager).then(() => controller, error => {
                this.initialized.delete(table);
                throw error;
            });
            this.initialized.set(table, pending);
        }
        return await pending as SDKControllers[T];
    }

    /** Read no more than two rows and reject ambiguous matches. */
    public async maybeOne<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], filter?: Filter<T>
    ): Promise<Pick<TableRows[T], C> | null> {
        const rows = await this.select(table, columns, {filter, limit: 2});
        if (rows.length > 1) throw new ConfigurationError('Multiple rows matched');
        return rows[0] ?? null;
    }

    /** Require exactly one match, distinguishing missing and ambiguous results. */
    public async one<T extends TableName, C extends TableColumn<T>>(table: T, columns: readonly C[], filter?: Filter<T>) {
        const row = await this.maybeOne(table, columns, filter);
        if (!row) throw new ConfigurationError('No row matched');
        return row;
    }

    /** Project one column from exactly one matching row. */
    public async scalar<T extends TableName, C extends TableColumn<T>>(table: T, column: C, filter?: Filter<T>) {
        return (await this.one(table, [column], filter))[column];
    }

    /** Check for a match using only the leading key and a one-row limit. */
    public async exists<T extends TableName>(table: T, filter?: Filter<T>): Promise<boolean> {
        const key = tableSchema(table).primaryKey[0] as TableColumn<T>;
        return (await this.select(table, [key], {filter, limit: 1})).length > 0;
    }

    /** Return detached cache counters without keys, SQL, parameters or row data. */
    public cacheReport(){
        return {queries:this.queries.cacheDecisions(),shared:this.parameterized.getCacheManager()?.getStats(),
            generation:scope(this.manager).version()};
    }

    /** Count matching rows as an exact decimal string. */
    public async count<T extends TableName>(table: T, filter?: Filter<T>): Promise<string> {
        tableSchema(table);
        const params: unknown[] = [];
        const where = filter ? ' WHERE ' + compileFilter(table, filter, params, this.lookupBudget()) : '';
        const result = await this.parameterized.execute(`SELECT COUNT(*) FROM ${table}${where}`, params);
        return String(result.rows[0][0]);
    }

    /** List visible modeled PUBLIC columns in ordinal order, optionally counting rows in groups of up to 16 tables. */
    public async catalog(options: {totals?: boolean} = {}) {
        const { rows } = await this.parameterized.execute(
            "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS " +
            "WHERE TABLE_SCHEMA = 'PUBLIC' ORDER BY TABLE_NAME, ORDINAL_POSITION", [], {batchRows: true});
        const columns = new Map<TableName, Array<{name: string; type: string; nullable: boolean}>>();
        for (const [table, name, type, nullable] of rows) {
            if (!Object.hasOwn(ControllerClasses, table)) continue;
            const group = columns.get(table) ?? [];
            group.push({ name, type, nullable: nullable === 'YES' });
            columns.set(table, group);
        }
        const names = [...columns.keys()];
        const totals = new Map<string,string>();
        if (options.totals && names.length) {
            for(let i=0;i<names.length;i+=16){
                const sql=names.slice(i,i+16).map(name=>"(SELECT CAST('"+name+"' AS VARCHAR(128)), COUNT(*) FROM "+name+")").join(' UNION ALL ');
                const {rows}=await this.parameterized.execute(`SELECT * FROM (${sql}) AS TOTALS(T,N)`,[]);
                for(const [table,count] of rows)totals.set(table,String(count));
            }
        }
        return names.map(name => ({name, columns: columns.get(name)!, total: totals.get(name)}));
    }

    /** Collect ordered PUBLIC columns, keys and indexes in three metadata queries. */
    public schemaSnapshot({cache=false}={}) {
        const current=scope(this.manager).global;
        if(current!==this.schemaGeneration){
            this.profiles.invalidate();
            this.schemaGeneration=current;
        }
        const load=()=>collectSchema(this.parameterized);
        return cache?this.profiles.schema(load):load();
    }

    /** Last DDL generation observed by the structural cache. */
    private schemaGeneration=0;

    /** Separate structure from statistics within this world. */
    private readonly profiles=new ProfileCache();

    /** Refresh profiling data after external writes. Omit tables after DDL or unknown dependencies. */
    public invalidate(tables?:readonly TableName[]) {
        this.profiles.invalidate(tables);
        const state=scope(this.manager);
        if(tables)for(const table of tables)state.change(table);
        else state.change();
    }

    /** Profile only the selected modeled columns within a caller-defined cost budget. */
    public async profileTable<T extends TableName>(table:T,columns:readonly TableColumn<T>[],options:ProfileOptions={}) {
        const fields=[...columns];
        StarMadeDB.projection(table,fields);
        const settings=profileBudget(options);
        const load=()=>collectProfile(this.parameterized,table,fields,settings);
        if(!options.cache)return load();
        const key=JSON.stringify([fields,settings,scope(this.manager).version(table)]);
        return this.profiles.profile(table,key,load);
    }

    /** Load up to 100 narrow rosters in input order on one read-only lease with one prepared layout. */
    public async fleetRosters(ids:readonly RowId[],limit=100){
        if(!this.manager.getConfiguration().connection.readOnly||ids.length>100)
            throw new ConfigurationError('Grouped rosters require a read-only world and at most 100 IDs');
        const keys=ids.map(rowId);
        const unique=[...new Set(keys)];
        const cap=StarMadeDB.limit(limit)+1;
        if(!unique.length)return [];
        const pool=this.parameterized.getConnectionManager()!;
        const lease=await pool.getConnection();
        try{
            if(!lease.readGroups)throw new ConfigurationError('Grouped reads unavailable');
            const groups=await lease.readGroups(StarMadeDB.rosterSql+cap,unique,cap);
            return keys.map(key=>StarMadeDB.roster(groups[unique.indexOf(key)],limit));
        }finally{await pool.releaseConnection(lease);}
    }

    /** Fixed aliases and ordering keep grouped and single reads identical. */
    private static readonly rosterSql='SELECT F.ID,F.NAME,M.ENTITY_ID FROM FLEETS F LEFT JOIN FLEET_MEMBERS M '+
        'ON F.ID=M.FLEET_ID WHERE F.ID=? ORDER BY M.LIST_INDEX,M.ID LIMIT ';

    /** Preserve missing and empty parents as distinct outcomes. */
    private static roster(rows:unknown[][],limit:number){
        if(!rows.length)return null;
        return {id:String(rows[0][0]),name:rows[0][1] as string|null,
            entityIds:rows.slice(0,limit).filter(row=>row[2]!=null).map(row=>String(row[2])),hasMore:rows.length>limit};
    }

    /** Read a compact fleet roster in one bounded join, retaining empty fleets and exact identifiers. */
    public async fleetRoster(id:RowId,limit=100){
        const {rows}=await this.parameterized.execute(StarMadeDB.rosterSql+'?',
            [rowId(id),StarMadeDB.limit(limit)+1],{batchRows:true});
        return StarMadeDB.roster(rows,limit);
    }

    /** Return sectors inside an inclusive integer sphere, nearest first with an exact ID tie-breaker. */
    public async nearbySectors({x,y,z,radius}:{x:number;y:number;z:number;radius:number},limit=100){
        const center=[x,y,z];
        if(![...center,radius].every(Number.isInteger)||radius<0||radius>2147483647||
            center.some(n=>n< -2147483648||n>2147483647))throw new ConfigurationError('Invalid sphere');
        const axes=['X','Y','Z'];
        const bounds=center.flatMap(n=>[Math.max(-2147483648,n-radius),Math.min(2147483647,n+radius)]);
        const box=axes.map(axis=>axis+' BETWEEN ? AND ?').join(' AND ');
        const square=axes.map(axis=>{
            const delta='(CAST('+axis+' AS DECIMAL(22,0))-CAST(? AS DECIMAL(22,0)))';
            return delta+'*'+delta;
        }).join('+');
        const columns=['ID','X','Y','Z'] as const;
        const sql='SELECT ID,X,Y,Z FROM (SELECT ID,X,Y,Z,'+square+' AS D FROM SECTORS WHERE '+box+
            ') AS S WHERE D<=CAST(? AS DECIMAL(22,0)) ORDER BY D,ID LIMIT ?';
        const rows=await this.runProjection('SECTORS',columns,sql,
            [...center.flatMap(n=>[n,n]),...bounds,String(BigInt(radius)**2n),StarMadeDB.limit(limit)+1]);
        return {rows:rows.slice(0,limit),hasMore:rows.length>limit};
    }

    /** Fetch independently capped sector and entity markers in an inclusive cube, radius 1 to 48. */
    public async viewport({x,y,z,radius}: {x:number; y:number; z:number; radius:number},
        limits: {entities?: number; sectors?: number} = {}) {
        if (![x,y,z,radius].every(Number.isSafeInteger) || radius < 1 || radius > 48 ||
            [x,y,z].some(n => Math.abs(n) + radius > 2147483647)) {
            throw new ConfigurationError('Invalid viewport bounds');
        }
        const filter = {all: (['X','Y','Z'] as const).map((column, i) => ({
            column, op: 'between' as const, lower: [x,y,z][i] - radius, upper: [x,y,z][i] + radius
        }))};
        const [sectors, entities] = await Promise.all([
            this.page('SECTORS', ['ID','X','Y','Z','TYPE','NAME','PROTECTION'], {filter, limit:limits.sectors}),
            this.page('ENTITIES', ['ID','UID','X','Y','Z','TYPE','NAME','FACTION'], {filter, limit:limits.entities})
        ]);
        return {sectors, entities};
    }

    /** Select a typed projection with an equality filter, ordering and a bounded limit. */
    public async select<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: SelectOptions<T> = {}
    ): Promise<Array<Pick<TableRows[T], C>>> {
        const {sql,parameters} = StarMadeDB.compileSelect(table,columns,options,this.lookupBudget());
        return this.runProjection(table,columns,sql,parameters);
    }

    /** Retry a compiled projection only for SQLSTATE 40001. The attempt cap includes the first read. */
    public async selectRetryable<T extends TableName,C extends TableColumn<T>>(
        table:T,columns:readonly C[],options:SelectOptions<T>={},attempts=2
    ) {
        const fields=[...columns];
        const {sql,parameters}=StarMadeDB.compileSelect(table,fields,options,this.lookupBudget());
        const values=structuredClone(parameters);
        return retryRead(()=>this.runProjection(table,fields,sql,values),attempts);
    }

    /** Inspect the statement offline using the SDK default parameter cap. Values are omitted. */
    public static describeSelect<T extends TableName, C extends TableColumn<T>>(
        table:T, columns:readonly C[], options:SelectOptions<T> = {}
    ) {
        const {sql,parameters,limit} = StarMadeDB.compileSelect(table,columns,options,100);
        return {sql,columns:[...columns],limit,parameterTypes:parameters.map(value=>typeof value)};
    }

    /** Explain a validated projection on the current database, returning only access strategies. */
    public async explainSelect<T extends TableName,C extends TableColumn<T>>(
        table:T,columns:readonly C[],options:SelectOptions<T>={}
    ){
        const {sql}=StarMadeDB.compileSelect(table,columns,options,this.lookupBudget());
        const pool=this.parameterized.getConnectionManager()!;
        const lease=await pool.getConnection();
        try{
            const {rows}=await lease.execute('EXPLAIN PLAN FOR '+sql);
            const access=rows.flatMap(([value])=>{
                const match=/^\s*access=(FULL SCAN|INDEX PRED|INDEX SCAN)\s*$/.exec(String(value));
                return match?[match[1]]:[];
            });
            return {table,access};
        }finally{await pool.releaseConnection(lease);}
    }

    /** Fetch positional values and their validated labels without building named row objects. */
    public async selectTuples<T extends TableName, const C extends readonly TableColumn<T>[]>(
        table:T, columns:C, options:SelectOptions<T> = {}
    ) {
        const {sql,parameters} = StarMadeDB.compileSelect(table,columns,options,this.lookupBudget());
        const labels = [...columns] as unknown as C;
        const result = await this.parameterized.execute(sql,parameters,{batchRows:true});
        return {columns:labels,rows:result.rows as unknown as Array<{[K in keyof C]:TableRows[T][C[K]]}>};
    }

    /** Compute named scalar aggregates in one scan, preserving exact counts and empty-set nulls. */
    public async statistics<T extends TableName,A extends Record<string,'count' | {sum:TableColumn<T>} |
        {min:TableColumn<T>} | {max:TableColumn<T>}>>(table:T,aggregates:A,filter?:Filter<T>) {
        tableSchema(table);
        const entries=Object.entries(aggregates);
        if(!entries.length||entries.length>32)throw new ConfigurationError('Expected 1 to 32 statistics');
        const expressions=entries.map(([alias,operation],index)=>{
            if(!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(alias))throw new ConfigurationError('Invalid alias');
            if(operation==='count')return 'COUNT(*) AS A'+index;
            const pairs=Object.entries(operation);
            if(pairs.length!==1||!['sum','min','max'].includes(pairs[0][0]))throw new ConfigurationError('Invalid aggregate');
            const [op,name]=pairs[0];
            const column=tableColumn(table,name);
            if(!['INTEGER','BIGINT','DECIMAL','DOUBLE'].includes(column.type))throw new ConfigurationError('Expected numeric column');
            return op.toUpperCase()+'('+column.name+') AS A'+index;
        });
        const params:unknown[]=[];
        const where=filter?' WHERE '+compileFilter(table,filter,params,this.lookupBudget()):'';
        const {rows}=await this.parameterized.execute('SELECT '+expressions.join(', ')+' FROM '+table+where,
            params,{batchRows:true,exactValues:true});
        return Object.fromEntries(entries.map(([name],i)=>[name,rows[0][i]===null?null:String(rows[0][i])])) as
            {[K in keyof A]:A[K] extends 'count'?string:string|null};
    }

    /** Resolve exact account and display names without choosing among collisions. */
    public async resolvePlayers(names:readonly string[]) {
        const requested=[...names];
        const unique=[...new Set(requested)];
        const fields=['ID','NAME','STARMADE_NAME','FACTION'] as const;
        type Player=Pick<TableRows['PLAYERS'],typeof fields[number]>;
        const matches=new Map<string,Player[]>();
        for(const name of unique)matches.set(name,[]);
        const cap=Math.floor((this.lookupBudget()-1)/2);
        if(!cap)throw new ConfigurationError('Insufficient player lookup parameter budget');
        for(let i=0;i<unique.length;i+=cap){
            const values=unique.slice(i,i+cap);
            const filter:Filter<'PLAYERS'>={any:[{column:'NAME',op:'in',values},{column:'STARMADE_NAME',op:'in',values}]};
            for await(const row of this.iterate('PLAYERS',fields,{filter,limit:500})){
                for(const name of new Set([row.NAME,row.STARMADE_NAME])){
                    if(values.includes(name))matches.get(name)!.push(row);
                }
            }
        }
        return requested.map(name=>{
            const rows=matches.get(name)!;
            return {name,matches:structuredClone(rows),status:rows.length===0?'missing' as const:
                rows.length===1?'unique' as const:'ambiguous' as const};
        });
    }

    /** Read directional route lists for each input sector, retaining both sides of self-links. */
    public async adjacency(points:readonly SectorPoint[]) {
        const sectors=points.map(point=>this.sectorCoordinates(point));
        const keys=sectors.map(values=>values.join(','));
        type Route=Awaited<ReturnType<StarMadeDB['routes']>>['rows'][number];
        const result=new Map<string,{incoming:Route[];outgoing:Route[]}>();
        for(const key of keys)result.set(key,{incoming:[],outgoing:[]});
        const unique=[...result.keys()];
        for(let start=0;start<unique.length;start+=12){
            const group=unique.slice(start,start+12);
            const chunk=group.map(key=>{
                const [x,y,z]=key.split(',').map(Number);
                return {x,y,z};
            });
            let cursor:string|undefined;
            do{
                const page=await this.routes(chunk,{cursor,limit:500});
                for(const row of page.rows){
                    const from=[row.FROM_X,row.FROM_Y,row.FROM_Z].join(',');
                    const to=[row.TO_X,row.TO_Y,row.TO_Z].join(',');
                    if(group.includes(from))result.get(from)!.outgoing.push(row);
                    if(group.includes(to))result.get(to)!.incoming.push(row);
                }
                cursor=page.nextCursor;
            }while(cursor);
        }
        return keys.map(key=>structuredClone(result.get(key)!));
    }

    /** Aggregate effect categories in SQL using the model UID registry, including unknown and null UIDs. */
    public async effectSummary(ids:readonly RowId[]) {
        const keys=ids.map(rowId);
        const unique=[...new Set(keys)];
        const categories=Object.entries(EFFECT_UIDS);
        const params=categories.flatMap(([,uids])=>[...uids]);
        const cap=this.lookupBudget()-params.length;
        if(cap<1)throw new ConfigurationError('Insufficient effect parameter budget');
        const cases=categories.map(([,uids],index)=>'WHEN EFFECT_UID IN ('+uids.map(()=>'?').join(',')+') THEN '+index);
        const summaries=new Map<string,{total:string;categories:Record<string,string>}>();
        for(const key of unique)summaries.set(key,{total:'0',categories:{}});
        for(let i=0;i<unique.length;i+=cap){
            const group=unique.slice(i,i+cap);
            const sql='SELECT ENTITY_ID,CATEGORY,COUNT(*) FROM (SELECT ENTITY_ID,CASE '+cases.join(' ')+
                ' ELSE -1 END AS CATEGORY FROM EFFECTS WHERE ENTITY_ID IN ('+group.map(()=>'?').join(',')+
                ')) AS G GROUP BY ENTITY_ID,CATEGORY';
            const {rows}=await this.parameterized.execute(sql,[...params,...group],{batchRows:true,exactValues:true});
            for(const [id,index,count] of rows){
                const summary=summaries.get(String(id))!;
                summary.categories[categories[index]?.[0]??'UNKNOWN']=String(count);
                summary.total=String(BigInt(summary.total)+BigInt(count));
            }
        }
        return keys.map(key=>structuredClone(summaries.get(key)!));
    }

    /** Project only selected fields. Round-robin allocation prevents a large parent from monopolizing a page. */
    public async fleetProjection<F extends TableColumn<'FLEETS'>,M extends TableColumn<'FLEET_MEMBERS'>,E extends TableColumn<'ENTITIES'>>(
        ids:readonly RowId[],fields:{fleet:readonly F[];member:readonly M[];entity:readonly E[]},
        options:{perFleet?:number;total?:number}={}
    ) {
        const fleet=[...fields.fleet],member=[...fields.member],entity=[...fields.entity];
        StarMadeDB.projection('FLEETS',fleet);
        StarMadeDB.projection('FLEET_MEMBERS',member);
        StarMadeDB.projection('ENTITIES',entity);
        const perFleet=StarMadeDB.limit(options.perFleet);
        let remaining=StarMadeDB.limit(options.total??1000);
        const keys=ids.map(rowId);
        const unique=[...new Set(keys)];
        const parents=await this.selectByIds('FLEETS',fleet,unique);
        type Member=Pick<TableRows['FLEET_MEMBERS'],M>;
        const groups=new Map<string,{fleet:Pick<TableRows['FLEETS'],F>;partial:boolean;members:{member:Member;id:string}[]}>();
        parents.forEach((value,i)=>{if(value)groups.set(unique[i],{fleet:value,partial:true,members:[]});});
        const columns=[...new Set([...member,'ENTITY_ID' as const])];
        const entities=new Set<string>();
        const cap=Math.min(16,this.lookupBudget());
        let pending=[...groups.keys()];
        while(remaining && pending.length){
            const take=Math.max(1,Math.floor(remaining/pending.length));
            const next:string[]=[];
            for(let i=0;i<pending.length&&remaining;){
                const chunk=pending.slice(i,i+Math.min(cap,remaining)).sort((a,b)=>Number(BigInt(a)-BigInt(b)));
                i+=chunk.length;
                // Read a bounded ordered prefix. Drop completed parents before repeating a skewed chunk.
                while(chunk.length){
                    const limit=Math.min(1001,chunk.length*(Math.min(take,perFleet)+1)+groups.get(chunk[0])!.members.length);
                    const sql='SELECT FLEET_ID AS PARENT_ID,'+columns.join(',')+
                        ' FROM FLEET_MEMBERS WHERE FLEET_ID IN ('+chunk.map(()=>'?').join(',')+
                        ') ORDER BY FLEET_ID,LIST_INDEX,ID LIMIT '+limit;
                    const {rows}=await this.parameterized.execute(sql,chunk,{batchRows:true});
                    const last=rows.length===limit?String(rows[limit-1][0]):undefined;
                    for(let j=chunk.length-1;j>=0;j--){
                        const key=chunk[j];
                        if(last!==undefined && j>0 && BigInt(key)>=BigInt(last))continue;
                        const group=groups.get(key)!;
                        const slice=rows.filter(row=>String(row[0])===key).slice(group.members.length);
                        const quota=Math.min(take,perFleet-group.members.length);
                        const data=this.mapRows('FLEET_MEMBERS',columns,slice.slice(0,quota).map(row=>row.slice(1)));
                        for(const row of data){
                            const id=String(row.ENTITY_ID);
                            entities.add(id);
                            group.members.push({id,member:Object.fromEntries(member.map(k=>[k,row[k]])) as Member});
                            remaining--;
                        }
                        group.partial=slice.length>quota;
                        if(group.partial && group.members.length<perFleet)next.push(key);
                        chunk.splice(j,1);
                    }
                }
            }
            pending=next;
        }
        const order=[...entities];
        const records=await this.selectByIds('ENTITIES',entity,order);
        const lookup=new Map(order.map((key,i)=>[key,records[i]]));
        return keys.map(key=>{
            const card=groups.get(key);
            return card?structuredClone({fleet:card.fleet,partial:card.partial,
                members:card.members.map(({id,member})=>({member,entity:lookup.get(id)!}))}):null;
        });
    }

    /** Return bounded ordered groups. Aggregate values use decimal strings, with SQL NULL preserved. */
    public async groupBy<T extends TableName, C extends TableColumn<T>,
        A extends Record<string,'count' | {sum: TableColumn<T>}>>(
        table:T, column:C, aggregates:A, limit=100
    ): Promise<Array<{key:TableRows[T][C]} & {[K in keyof A]:string|null}>> {
        const key = tableColumn(table,column);
        const entries = Object.entries(aggregates);
        if (!entries.length || entries.length > 32) throw new ConfigurationError('Expected 1 to 32 aggregates');
        const expressions = entries.map(([name,op],index)=>{
            if (name === 'key' || !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name)) throw new ConfigurationError('Invalid alias');
            if (op === 'count') return 'COUNT(*) AS A'+index;
            const source = tableColumn(table,op.sum);
            if (!['INTEGER','BIGINT','DECIMAL','DOUBLE'].includes(source.type)) throw new ConfigurationError('Expected a numeric column');
            return 'SUM('+source.name+') AS A'+index;
        });
        const sql = `SELECT ${key.name}, ${expressions.join(', ')} FROM ${table} GROUP BY ${key.name} ORDER BY ${key.name} LIMIT ?`;
        const result = await this.parameterized.execute(sql,[StarMadeDB.limit(limit)],{batchRows:true,exactValues:true});
        return result.rows.map(([key,...values])=>({key,...Object.fromEntries(entries.map(([name],i)=>
            [name,values[i] === null ? null : String(values[i])]))})) as Array<{key:TableRows[T][C]} & {[K in keyof A]:string|null}>;
    }

    /** Select a projection and return timings and row counts without exposing values. */
    public async selectWithDiagnostics<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: SelectOptions<T> = {}
    ): Promise<{ rows: Array<Pick<TableRows[T], C>>; diagnostic: SDKQueryDiagnostic }> {
        const start = performance.now();
        const {sql,parameters} = StarMadeDB.compileSelect(table,columns,options,this.lookupBudget());
        const result = await this.parameterized.execute(sql,parameters,{batchRows:true,diagnostics:true});
        const rows = this.mapRows(table,columns,result.rows);
        return { rows, diagnostic: { elapsedMs: performance.now() - start, jdbcMs: result.timings!.jdbcMs, poolMs: result.timings!.poolMs,
            rowCount: rows.length, fromCache: Boolean(result.fromCache) } };
    }

    /** Compile one allowlisted projection shared by descriptions, objects and tuples. */
    private static compileSelect<T extends TableName, C extends TableColumn<T>>(
        table:T, columns:readonly C[], options:SelectOptions<T>, budget:number
    ) {
        const projection = StarMadeDB.projection(table, columns);
        const limit = StarMadeDB.limit(options.limit);
        const clauses: string[] = [];
        const parameters: unknown[] = [];
        for (const [name, value] of Object.entries(options.where ?? {})) {
            tableColumn(table, name);
            if (value === null) clauses.push(`${name} IS NULL`);
            else {
                clauses.push(`${name} = ?`);
                parameters.push(value);
            }
        }
        if (options.filter) clauses.push(compileFilter(table, options.filter, parameters, budget));
        const order = options.orderBy ? tableColumn(table, options.orderBy).name : undefined;
        const direction = options.direction ?? 'ASC';
        if (direction !== 'ASC' && direction !== 'DESC') throw new ValidationError('direction', direction, 'Expected ASC or DESC');
        const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
        const orderBy = order ? ` ORDER BY ${order} ${direction}` : '';
        return {sql:`SELECT ${projection} FROM ${table}${where}${orderBy} LIMIT ?`,parameters:[...parameters,limit],limit};
    }

    /** Original private bytes, indexed by detached public snapshots in this scope. */
    private readonly snapshots = new WeakMap<BinaryCell, {
        field: BinaryField; id: string; bytes: Buffer | null; profile: DatabaseProfile;
    }>();

    /** Private SQL bindings never reference mutable caller-visible edit previews. */
    private readonly edits = new WeakMap<PreparedBinaryEdit, {
        key: string; table:TableName; sql: string; parameters: unknown[];
    }>();

    /** Retain the JDBC result privately for later conditional editing. */
    private rememberCell(field: BinaryField, id: string, value: Int8Array | null, profile: DatabaseProfile = 'current') {
        const bytes = value === null ? null : Buffer.from(value);
        const snapshot = snapshotBinaryCell(field, bytes, profile);
        this.snapshots.set(snapshot, {field, id, bytes, profile});
        return snapshot;
    }

    /** Fetch positional, independently owned cells in bounded groups. Missing rows are null. */
    public async binaryCells<M extends keyof BinaryModes = 'full'>(field: BinaryField, ids: readonly RowId[],
        options: { mode?: M; maxBytes?: number; profile?: DatabaseProfile } = {}): Promise<Array<BinaryModes[M] | null>> {
        const {table, column} = binaryColumn(field);
        const keys = ids.map(rowId);
        const unique = [...new Set(keys)];
        const cap = this.lookupBudget();
        const max = options.maxBytes ?? 16777216;
        if (!Number.isSafeInteger(max) || max < 0) throw new ConfigurationError('Invalid binary byte budget');
        const metadata = options.mode === 'metadata';
        const projection = metadata ? `OCTET_LENGTH(${column})` : column;
        const values = new Map<string, Int8Array | number | null>();
        const copies = new Map<string,number>();
        for (const key of keys) copies.set(key,(copies.get(key) ?? 0)+1);
        let used = 0;
        for (let i = 0; i < unique.length; i += cap) {
            const group = unique.slice(i, i + cap);
            const sql = `SELECT ID, ${projection} AS CELL_VALUE FROM ${table} WHERE ID IN (${group.map(() => '?').join(',')})`;
            const result = await this.parameterized.execute(sql, group, {batchRows:true, exactValues:true});
            for (const [id, value] of result.rows) {
                if (!metadata && value !== null) {
                    used += value.length * copies.get(String(id))!;
                    if (used > max) throw new ConfigurationError('Binary byte budget exceeded');
                }
                values.set(String(id), value);
            }
        }
        return keys.map(key => {
            const value = values.get(key);
            if (value === undefined) return null;
            if (metadata) return {size:value === null ? null : Number(value)};
            const bytes = value as Int8Array | null;
            if (options.mode === 'bytes') return {bytes:bytes === null ? null : Buffer.from(bytes)};
            if (options.mode === 'revision') return {revision:bytes === null ? null : documentRevision(Buffer.from(bytes))};
            return this.rememberCell(field, key, bytes, options.profile);
        }) as Array<BinaryModes[M] | null>;
    }

    /** Validate each distinct known field in order, discarding pages before moving to the next field. */
    public async *validateFields(fields:readonly BinaryField[],sampleLimit=10,profile:DatabaseProfile='current'){
        for(const field of new Set(fields))yield await this.validateBinary(field,sampleLimit,profile);
    }

    /** Read a station page and global totals. Item decoding requires an explicit second call. */
    public async tradeSummary(options:Pick<PageOptions<'TRADE_NODES'>,'cursor'|'limit'>={}) {
        const page=await this.tradeNodes(options);
        const ids=page.rows.map(row=>row.ID);
        const totals=await this.statistics('TRADE_NODES',{stations:'count',credits:{sum:'CREDITS'}});
        return {...page,totals,loadItems:()=>this.binaryCells('TRADE_NODES.ITEMS',ids)};
    }

    /** Preview or commit one ordered visibility cleanup chunk. Resume with the returned key after commit. */
    public async cleanupVisibility(observer:RowId,cutoff:RowId,options:{
        limit?:number;after?:Pick<TableRows['VISIBILITY'],'X'|'Y'|'Z'>;apply?:boolean
    }={}) {
        const {apply=false,limit,after}=options;
        return this.atomic(async tx=>{
            const {rows,next}=await tx.expiredObservations(observer,cutoff,{limit,after});
            const counts=apply?await tx.removeObservations(observer,rows):[];
            return {rows,next,candidates:rows.length,applied:apply,removed:counts.filter(n=>n===1).length,
                unknown:counts.filter(n=>n===null).length};
        });
    }

    /** Read the entity and optional memberships independently from a size-limited indexed Tag resource. */
    public async inspectBundle(id:RowId,options:{
        lookup?:Awaited<ReturnType<typeof indexEntityFiles>>;memberships?:number;maxBytes?:number;
        tagPaths?:EntityDocumentResource['tagPaths']
    }){
        const {lookup,memberships,maxBytes=16*1024*1024,tagPaths}=options;
        if(!Number.isSafeInteger(maxBytes)||maxBytes<0)throw new ConfigurationError('Invalid sidecar size');
        const card=await this.inspectEntity(id);
        if(!card)return null;
        const links=memberships===undefined?undefined:await this.page('FLEET_MEMBERS',['FLEET_ID','LIST_INDEX'],{
            filter:{column:'ENTITY_ID',op:'eq',value:card.entity.ID},limit:memberships
        });
        const base={entity:card.entity,memberships:links};
        if(!lookup)return {...base,resource:undefined};
        try{
            const file=await lookup(card.entity.UID,maxBytes);
            if(file.status!=='found')return {...base,resource:{status:file.status}};
            if(file.bytes.length>maxBytes)return {...base,resource:{status:'oversize' as const}};
            const inspection=await inspectEntityResource({source:file.bytes,options:{filename:file.name},tagPaths});
            return {...base,resource:{status:'found' as const,identity:file.identity,name:file.name,inspection}};
        }catch{return {...base,resource:{status:'unreadable' as const}};}
    }

    /** Scan one known column one page at a time, keeping only diagnostic counts and bounded samples. */
    public async validateBinary(field: BinaryField, sampleLimit = 10, profile: DatabaseProfile = 'current') {
        if (!Number.isSafeInteger(sampleLimit) || sampleLimit < 0 || sampleLimit > 1000) {
            throw new ConfigurationError('Invalid sample limit');
        }
        const {table, column} = binaryColumn(field);
        const codes: Record<string,number> = {};
        const samples: Array<{id:string; diagnostic:SDKDecodeDiagnostic}> = [];
        let checked = 0;
        let invalid = 0;
        for await (const row of this.iterate(table, ['ID', column] as TableColumn<typeof table>[], {limit:32})) {
            checked++;
            const record = row as Record<string,unknown>;
            if (record[column] === null) continue;
            const result = tryInspectBinary(field, record[column] as Int8Array, profile);
            if (!result.ok) {
                invalid++;
                const code = result.diagnostic.code;
                codes[code] = (codes[code] ?? 0) + 1;
                if (samples.length < sampleLimit) samples.push({id:String(record.ID), diagnostic:result.diagnostic});
            }
        }
        return {table, field, profile, checked, invalid, codes, samples};
    }

    /** Prepare from a snapshot owned by this scope. No additional read is performed. */
    public editCell(before: BinaryCell, replacement: Int8Array | Uint8Array): PreparedBinaryEdit {
        const saved = this.snapshots.get(before);
        if (!saved) throw new ConfigurationError('Snapshot does not belong to this scope');
        const {field, profile} = saved;
        return this.planCell(before, this.checkedReplacement(field, replacement, profile));
    }

    /** Validate and detach the candidate before performing any asynchronous read. */
    private checkedReplacement(field: BinaryField, replacement: Int8Array | Uint8Array, profile?: DatabaseProfile) {
        if (!(replacement instanceof Uint8Array) && !(replacement instanceof Int8Array)) {
            throw new ValidationError('replacement', typeof replacement, 'Expected a byte array');
        }
        const after = snapshotBinaryCell(field, replacement, profile);
        const inspected = after.inspection;
        if (!inspected.ok) throw new DecodeError(inspected.diagnostic.code, 'Invalid replacement bytes', inspected.diagnostic);
        return after;
    }

    /** Build the SQL predicate from private bytes. HSQLDB equality alone can ignore trailing zero padding. */
    private planCell(before: BinaryCell, after: ReturnType<StarMadeDB['checkedReplacement']>): PreparedBinaryEdit {
        const {field, id, bytes, profile} = this.snapshots.get(before)!;
        const {table, column} = binaryColumn(field);
        const next = Buffer.from(after.bytes);
        const predicate = bytes === null ? `${column} IS NULL` : `${column} = ? AND OCTET_LENGTH(${column}) = ?`;
        const sql = `UPDATE ${table} SET ${column} = ? WHERE ID = ? AND ${predicate}`;
        const parameters = [next, id, ...(bytes === null ? [] : [bytes, bytes.length])];
        const description = {profile, expectedRevision:bytes === null ? null : documentRevision(bytes),
            sizeDelta:next.length - (bytes?.length ?? 0), recovery:'Reload and review the current cell before retrying.'};
        const plan = {field, id, before, after, description, apply:() => this.updateBinaryCell(table, sql, parameters)};
        this.edits.set(plan, {key:field + ':' + id, table, sql, parameters});
        return plan;
    }

    /** Run a write callback once on a single lease, rolling back all changes on failure. */
    public async atomic<R>(task:(session:WriteSession)=>Promise<R>):Promise<R> {
        if(this.manager.getConfiguration().connection.readOnly) throw new ConfigurationError('Requires a writable world');
        const manager=this.manager.getModule<TransactionManager>('TransactionManager')!;
        return await manager.executeTransaction(async tx=>{
            const failures:unknown[]=[];
            const session=writeSession(tx,async (table,columns,options={})=>{
                const {sql,parameters}=StarMadeDB.compileSelect(table,columns,options,this.lookupBudget());
                const result=await tx.getConnection().execute(sql,parameters,{batchRows:true});
                return this.mapRows(table,columns,result.rows);
            },error=>failures.push(error));
            const result=await task(session);
            if(failures.length)throw failures[0];
            return result;
        },{maxRetries:1});
    }

    /** Apply distinct conditional edits in one transaction. A single stale cell rolls back all writes. */
    public async applyEdits(plans: readonly PreparedBinaryEdit[]): Promise<void> {
        if (this.manager.getConfiguration().connection.readOnly) throw new ConfigurationError('Requires a writable world');
        if (!plans.length) return;
        const seen = new Set<string>();
        const writes = plans.map(plan => {
            const write = this.edits.get(plan);
            if (!write) throw new ConfigurationError('Edit does not belong to this scope');
            if (seen.has(write.key)) throw new ConfigurationError('Duplicate binary edit');
            seen.add(write.key);
            return write;
        });
        const manager = this.manager.getModule<TransactionManager>('TransactionManager')!;
        await manager.executeTransaction(async tx => {
            for (const {sql,parameters} of writes) {
                const result = await tx.execute(sql, parameters);
                if (result.affectedRows !== 1) throw new ConflictError('Binary cell revision changed');
            }
        }, {maxRetries:1});
    }

    /** Read one supported SQL binary cell with a byte revision and a Decoder outcome. */
    public async readBinaryCell(field: BinaryField, id: RowId, profile?: DatabaseProfile): Promise<BinaryCell | null> {
        const { table, column } = binaryColumn(field);
        const key = rowId(id);
        const result = await this.parameterized.execute(
            `SELECT ${column} FROM ${table} WHERE ID = ?`, [key], { batchRows: true });
        const row = result.rows[0];
        return row ? this.rememberCell(field, key, row[0], profile) : null;
    }

    /**
     * Prepare an edit for a previously observed byte revision. An existing SQL NULL has a null revision.
     * @throws {ConflictError} If the row disappeared or its revision no longer matches.
     * @throws {DecodeError} If the replacement bytes do not decode.
     */
    public async prepareBinaryEdit(field: BinaryField, id: RowId, expectedRevision: string | null,
        replacement: Int8Array | Uint8Array, profile?: DatabaseProfile): Promise<PreparedBinaryEdit> {
        binaryColumn(field);
        const key = rowId(id);
        const after = this.checkedReplacement(field, replacement, profile);
        const before = await this.readBinaryCell(field, key, profile);
        if (!before || before.revision !== expectedRevision) throw new ConflictError('Binary cell revision changed');
        return this.planCell(before, after);
    }

    /** Inspect a single entity and optionally open a document chosen by the caller. */
    public async inspectEntity(id: RowId, resource?: EntityResource): Promise<EntityInspection | null> {
        const [entity] = await this.select('ENTITIES', entityColumns, { where: { ID: rowId(id) }, limit: 1 });
        if (!entity) return null;
        return resource ? { entity, resource: await inspectEntityResource(resource) } : { entity };
    }

    /** Resolve a single integer key for cursor and positional lookups. */
    private integerKey(table: TableName) {
        const { primaryKey } = tableSchema(table);
        if (primaryKey.length !== 1) throw new ConfigurationError('Lookup requires a single primary key');
        const key = tableColumn(table, primaryKey[0]);
        if (key.type !== 'BIGINT' && key.type !== 'INTEGER') throw new ConfigurationError('Lookup requires an integer primary key');
        return key;
    }

    /** Limit IN predicates to the configured driver budget and at most 100 keys. */
    private lookupBudget(): number {
        const cap = this.parameterized.getConfiguration()?.maxParametersPerQuery || 100;
        if (!Number.isSafeInteger(cap) || cap < 1) throw new ConfigurationError('Invalid parameter budget');
        return Math.min(cap, 100);
    }

    /** Create a scoped lookup. Only immutable snapshots may retain missing rows. */
    public lookup<T extends TableName,C extends TableColumn<T>>(table:T,columns:readonly C[],policy:ReadPolicy,capacity=256){
        checkPolicy(policy,!!this.manager.getConfiguration().connection.readOnly);
        StarMadeDB.projection(table,columns);
        this.integerKey(table);
        const fields=[...columns];
        const delegate=snapshotLookup(async id=>(await this.selectByIds(table,fields,[id]))[0],
            ()=>!!this.closing,capacity,()=>scope(this.manager).version(table),policy==='snapshot');
        return {...delegate,get:(id:RowId,signal?:AbortSignal)=>delegate.get(id,{signal,fresh:policy==='fresh'})};
    }

    /** Create an isolated lookup cache for a read-only world with no external writers. */
    public snapshotLookup<T extends TableName,C extends TableColumn<T>>(table:T,columns:readonly C[],capacity=256) {
        if(!this.manager.getConfiguration().connection.readOnly) throw new ConfigurationError('Requires a read-only snapshot');
        StarMadeDB.projection(table,columns);
        this.integerKey(table);
        const fields=[...columns];
        return snapshotLookup(async id=>(await this.selectByIds(table,fields,[id]))[0],()=>!!this.closing,capacity,()=>scope(this.manager).version(table));
    }

    /** Fetch a projection in input order. Missing IDs return null and duplicate IDs get independent copies. */
    public async selectByIds<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], ids: readonly RowId[]
    ): Promise<Array<Pick<TableRows[T], C> | null>> {
        StarMadeDB.projection(table, columns);
        const key = this.integerKey(table).name as C;
        const selection = [...new Set([...columns, key])];
        const cap = this.lookupBudget();
        const keys = ids.map(rowId);
        const unique = [...new Set(keys)];
        const found = new Map<string, Pick<TableRows[T], C>>();
        for (let start = 0; start < unique.length; start += cap) {
            const chunk = unique.slice(start, start + cap);
            const sql = `SELECT ${selection.join(', ')} FROM ${table} WHERE ${key} IN (${chunk.map(() => '?').join(', ')})`;
            const rows = await this.runProjection(table, selection, sql, chunk);
            for (const row of rows) {
                found.set(String(row[key]), Object.fromEntries(columns.map(name => [name, row[name]])) as Pick<TableRows[T], C>);
            }
        }
        return keys.map(id => structuredClone(found.get(id) ?? null));
    }

    /** Fetch a stable ordered page, projecting away any hidden seek columns. */
    public async page<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: PageOptions<T> = {}
    ): Promise<{ rows: Array<Pick<TableRows[T], C>>; hasMore: boolean; nextCursor?: string }> {
        const visible = [...columns];
        if (!visible.length || new Set(visible).size !== visible.length)
            throw new ValidationError('columns', visible, 'Expected distinct projection columns');
        const types = visible.map(name=>tableColumn(table,name).type);
        const limit = StarMadeDB.limit(options.limit);
        const order = pageOrder(table, options);
        const identity = pageIdentity(table, order, options);
        const selection = [...new Set([...visible, ...order.map(key => key.name as C)])];
        const parameters: unknown[] = [];
        const conditions: string[] = [];
        if (options.filter) conditions.push(compileFilter(table, options.filter, parameters, this.lookupBudget()));
        if (options.cursor !== undefined) {
            const legacy = !options.filter && !options.order && order.length === 1 && order[0].type !== 'VARCHAR';
            conditions.push(seek(table, order, identity, options.cursor, legacy, parameters));
        }
        const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
        const sort = order.map(({name,direction}) => name + ' ' + direction + ' NULLS LAST').join(', ');
        const sql = `SELECT ${selection.join(', ')} FROM ${table}${where} ORDER BY ${sort} LIMIT ?`;
        const {rows} = await this.parameterized.execute(sql,[...parameters,limit+1],{batchRows:true});
        const hasMore = rows.length > limit;
        const nextCursor = hasMore ? 'v1.' + Buffer.from(JSON.stringify(
            [identity, ...order.map(key => rows[limit-1][selection.indexOf(key.name as C)])])).toString('base64url') : undefined;
        return {rows:this.mapRows(table,visible,rows.slice(0,limit),types),hasMore,nextCursor};
    }

    /** Fetch the next bounded page only when the caller resumes the iterator. */
    public async *batches<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: PageOptions<T> = {}
    ): AsyncGenerator<Array<Pick<TableRows[T], C>>> {
        let cursor = options.cursor;
        do {
            const page = await this.page(table, columns, {...options, cursor});
            if (page.rows.length) yield page.rows;
            cursor = page.nextCursor;
        } while (cursor);
    }

    /** Iterate selected fields without holding a connection between items. */
    public async *iterate<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: PageOptions<T> = {}
    ): AsyncGenerator<Pick<TableRows[T], C>> {
        for await (const batch of this.batches(table, columns, options)) yield* batch;
    }

    /** Await each sink write before advancing. A rejected write leaves the current page unacknowledged. */
    public async exportRows<T extends TableName, C extends TableColumn<T>>(
        table:T, columns:readonly C[], write:(line:string)=>Promise<void>, options:ExportOptions<T> = {}
    ) {
        const start = performance.now();
        let cursor = options.cursor;
        let rows = 0;
        let consumerMs = 0;
        let firstRowMs: number | null = null;
        let lastRowMs: number | null = null;
        do {
            options.signal?.throwIfAborted();
            const page = await this.page(table,columns,{...options,cursor});
            for (const row of page.rows) {
                options.signal?.throwIfAborted();
                const line = encodeExportRow(row,options.format ?? 'ndjson');
                const ready = performance.now();
                lastRowMs = ready-start;
                firstRowMs ??= lastRowMs;
                await write(line);
                consumerMs += performance.now()-ready;
                rows++;
            }
            options.signal?.throwIfAborted();
            cursor = page.nextCursor;
            if (cursor) await options.checkpoint?.(cursor);
        } while (cursor);
        return {rows,firstRowMs,lastRowMs,consumerMs};
    }

    /** Resolve account and display names without arbitrarily choosing an ambiguous result. */
    public async playersNamed(name:string) {
        return this.select('PLAYERS',['ID','NAME','STARMADE_NAME','FACTION'],{orderBy:'ID',limit:1000,filter:{any:[
            {column:'NAME',op:'eq',value:name},{column:'STARMADE_NAME',op:'eq',value:name}
        ]}});
    }

    /** Page both message directions by descending timestamp with an exact ID tie breaker. */
    public conversation(a:string,b:string,options:Pick<PageOptions<'PLAYER_MESSAGES'>,'cursor'|'limit'> = {}) {
        return this.page('PLAYER_MESSAGES',['ID','SENDER','RECEIVER','TOPIC','MESSAGE','SENT'],{
            ...options,order:[{column:'SENT',direction:'DESC'},{column:'ID',direction:'DESC'}],
            filter:{any:[[a,b],[b,a]].map(([sender,receiver])=>({all:[
                {column:'SENDER',op:'eq',value:sender},{column:'RECEIVER',op:'eq',value:receiver}
            ]}))}
        });
    }

    /** Page territory markers without transferring system metadata or resource blobs. */
    public territory(options:PageOptions<'SYSTEMS'> = {}) {
        return this.page('SYSTEMS',['ID','X','Y','Z','TYPE','OWNER_UID','OWNER_FACTION'],options);
    }

    /** Page trade stations. Fetch ITEMS separately with binaryCells for selected stations. */
    public tradeNodes(options:PageOptions<'TRADE_NODES'> = {}) {
        return this.page('TRADE_NODES',['ID','SEC_X','SEC_Y','SEC_Z','STATION_NAME','FACTION','VOLUME','CAPACITY'],options);
    }

    /** Count effects by exact entity ID in bounded groups, returning zero for absent entities. */
    public async effectCounts(ids:readonly RowId[]) {
        const keys = ids.map(rowId);
        const unique = [...new Set(keys)];
        const cap = this.lookupBudget();
        const counts = new Map<string,string>();
        for (let i=0;i<unique.length;i+=cap) {
            const group = unique.slice(i,i+cap);
            const sql = `SELECT ENTITY_ID,COUNT(*) FROM EFFECTS WHERE ENTITY_ID IN (${group.map(()=>'?').join(',')}) GROUP BY ENTITY_ID`;
            const result = await this.parameterized.execute(sql,group);
            for (const [id,count] of result.rows) counts.set(String(id),String(count));
        }
        return keys.map(key=>counts.get(key) ?? '0');
    }

    /** Validate and flatten a world sector for exact positional comparisons. */
    private sectorCoordinates(point:SectorPoint) {
        const values = [point.x,point.y,point.z];
        if (!values.every(n=>Number.isInteger(n) && n>=-2147483648 && n<=2147483647)) throw new ConfigurationError('Invalid sector');
        return values;
    }

    /** Return one exact entity count per requested sector, preserving order and duplicates. */
    public async sectorCounts(points:readonly SectorPoint[]) {
        const coords = points.map(point=>this.sectorCoordinates(point));
        const counts = new Map<string,string>();
        const cap = Math.floor(this.lookupBudget()/3);
        if (!cap) throw new ConfigurationError('A sector requires three bindings');
        for (let i=0;i<coords.length;i+=cap) {
            const group = coords.slice(i,i+cap);
            const where = group.map(()=>'(X=? AND Y=? AND Z=?)').join(' OR ');
            const result = await this.parameterized.execute('SELECT X,Y,Z,COUNT(*) FROM ENTITIES WHERE '+where+' GROUP BY X,Y,Z',group.flat());
            for (const [x,y,z,count] of result.rows) counts.set([x,y,z].join(),String(count));
        }
        return coords.map(point=>counts.get(point.join()) ?? '0');
    }

    /** Return incoming and outgoing links once each, including routes within the requested set. */
    public async routes(points:readonly SectorPoint[],options:Pick<PageOptions<'FTL'>,'cursor'|'limit'> = {}) {
        if (!points.length || points.length>12) throw new ConfigurationError('Expected 1 to 12 sectors');
        const any:Filter<'FTL'>[] = [];
        for (const point of points) {
            const [x,y,z] = this.sectorCoordinates(point);
            for (const prefix of ['FROM','TO'] as const) {
                any.push({all:[{column:`${prefix}_X`,op:'eq',value:x},{column:`${prefix}_Y`,op:'eq',value:y},
                    {column:`${prefix}_Z`,op:'eq',value:z}]});
            }
        }
        return this.page('FTL',['ID','FROM_X','FROM_Y','FROM_Z','TO_X','TO_Y','TO_Z','TYPE'],{...options,filter:{any}});
    }

    /** Measure occupancy and byte lengths without transferring or decoding the payloads. */
    public async binaryUsage(field: BinaryField) {
        const {table,column} = binaryColumn(field);
        const length = `OCTET_LENGTH(${column})`;
        const sql = `SELECT COUNT(*), COUNT(${column}), COALESCE(SUM(${length}),0), COALESCE(MAX(${length}),0) FROM ${table}`;
        const [[rows,populated,bytes,largest]] = (await this.parameterized.execute(sql,[],{exactValues:true})).rows;
        return {rows:String(rows),populated:String(populated),bytes:String(bytes),largest:String(largest)};
    }

    /** Resolve each unique docking ancestor once per request, including missing targets. */
    public async dockingChains(ids:readonly RowId[],maxDepth=32) {
        if(!Number.isInteger(maxDepth)||maxDepth<1||maxDepth>128) throw new ConfigurationError('Invalid docking limit');
        const roots=ids.map(rowId);
        const parents=new Map<string,string|null|undefined>();
        let frontier=[...new Set(roots)];
        for(let depth=0;depth<maxDepth && frontier.length;depth++){
            const rows=await this.selectByIds('ENTITIES',['DOCKED_TO'],frontier);
            frontier.forEach((id,index)=>parents.set(id,rows[index]?.DOCKED_TO));
            const next=new Set<string>();
            for(const id of frontier){
                const parent=parents.get(id);
                if(parent!=null && parent!=='-1' && !parents.has(parent)) next.add(parent);
            }
            frontier=[...next];
        }
        return roots.map(root=>{
            const ids:string[]=[];
            let id=root;
            while(ids.length<maxDepth){
                const parent=parents.get(id);
                if(parent===undefined) return {ids,stop:'missing',target:id} as const;
                ids.push(id);
                if(parent===null||parent==='-1') return {ids,stop:'root'} as const;
                if(ids.includes(parent)) return {ids,stop:'cycle',target:parent} as const;
                id=parent;
            }
            return {ids,stop:'limit',target:id} as const;
        });
    }

    /** Include the flagship even when it is missing from the capped membership page. */
    public async fleetHierarchy(ids:readonly RowId[],options:{perFleet?:number;total?:number}={}) {
        const cards=await this.fleetSummary(ids,options);
        const flags=await this.selectByIds('ENTITIES',['ID','UID','NAME','TYPE'],
            cards.flatMap(card=>card?[card.fleet.FLAGSHIP_ID]:[]));
        let i=0;
        return cards.map(card=>card?{...card,flagship:flags[i++]}:null);
    }

    /** Fetch compact fleet cards in request order. Limits count distinct fleets and exclude duplicate copies. */
    public async fleetSummary(ids:readonly RowId[], options:{perFleet?:number;total?:number} = {}) {
        const perFleet = StarMadeDB.limit(options.perFleet);
        const total = StarMadeDB.limit(options.total ?? 1000);
        const keys = ids.map(rowId);
        const unique = [...new Set(keys)];
        const fleets = await this.selectByIds('FLEETS',['ID','NAME','OWNER','FLAGSHIP_ID'],unique);
        const found = fleets.filter(fleet=>fleet !== null);
        const memberFields = ['ID','FLEET_ID','ENTITY_ID','LIST_INDEX'] as const;
        type Member = Pick<TableRows['FLEET_MEMBERS'],typeof memberFields[number]>;
        const groups = new Map<string,Member[]>();
        const partial = new Set<string>();
        const entities = new Set<string>();
        let remaining = total;
        // A capped scan can stop in the middle of a parent. Mark every unvisited parent explicitly.
        const cap = Math.min(16,this.lookupBudget());
        for (let i=0;i<found.length;i+=cap) {
            const chunk = found.slice(i,i+cap);
            if (!remaining) {
                for (const fleet of chunk) partial.add(fleet.ID);
                continue;
            }
            const limit = Math.min(1000,chunk.length*(perFleet+1),remaining+1);
            const sql = `SELECT ID,FLEET_ID,ENTITY_ID,LIST_INDEX FROM FLEET_MEMBERS WHERE FLEET_ID IN (${chunk.map(()=>'?').join(',')}) ORDER BY FLEET_ID,LIST_INDEX,ID LIMIT ${limit}`;
            const rows = await this.runProjection('FLEET_MEMBERS',memberFields,sql,chunk.map(fleet=>fleet.ID));
            for (const row of rows) {
                const group = groups.get(row.FLEET_ID) ?? [];
                if (group.length >= perFleet || remaining === 0) {
                    partial.add(row.FLEET_ID);
                    continue;
                }
                group.push(row);
                groups.set(row.FLEET_ID,group);
                remaining--;
                entities.add(row.ENTITY_ID);
            }
            if (rows.length === limit) {
                const last = BigInt(rows[limit-1].FLEET_ID);
                for (const fleet of chunk) if (BigInt(fleet.ID) >= last) partial.add(fleet.ID);
            }
        }
        const records = await this.selectByIds('ENTITIES',['ID','UID','NAME','TYPE'],[...entities]);
        const byId = new Map([...entities].map((id,i)=>[id,records[i]]));
        const cards = new Map(found.map(fleet=>[fleet.ID,{fleet,partial:partial.has(fleet.ID),
            members:(groups.get(fleet.ID) ?? []).map(member=>({member,entity:byId.get(member.ENTITY_ID)!}))}]));
        return keys.map(key=>structuredClone(cards.get(key) ?? null));
    }

    /** Load fleets in input order and hydrate selected relations with grouped queries. */
    public async findFleets(ids: readonly (number | bigint | string)[], options: FleetLoadOptions = {}): Promise<Array<FleetView | null>> {
        const cap = this.lookupBudget();
        const fleets = await (await this.controller('FLEETS')).findByIds(ids);
        const includeEntities = options.include?.includes('members.entity') ?? false;
        const includeMembers = includeEntities || options.include?.includes('members');
        const keys = [...new Set(fleets.flatMap(fleet => fleet ? [String(fleet.get('ID'))] : []))];
        if (!includeMembers) return fleets.map(fleet => fleet ? { fleet } : null);
        const members: FleetMembersModel[] = [];
        for (let offset = 0; offset < keys.length; offset += cap) {
            const chunk = keys.slice(offset, offset + cap);
            const result = await this.parameterized.execute(
                `SELECT * FROM FLEET_MEMBERS WHERE FLEET_ID IN (${chunk.map(() => '?').join(',')}) ORDER BY LIST_INDEX, ID`, chunk, { batchRows: true });
            members.push(...result.rows.map(row => FleetMembersModel.fromRow(Object.fromEntries(
                result.columns.map((column, index) => [column.name, row[index]])))));
        }
        const entities = includeEntities ? await (await this.controller('ENTITIES')).findByIds(members.map(member => String(member.get('ENTITY_ID')))) : [];
        const byFleet = new Map<string, FleetMemberView[]>();
        for (const [index, member] of members.entries()) {
            const id = String(member.get('FLEET_ID'));
            const group = byFleet.get(id) ?? [];
            group.push(includeEntities ? { member, entity: entities[index] } : { member });
            byFleet.set(id, group);
        }
        return fleets.map(fleet => fleet ? { fleet, members: byFleet.get(String(fleet.get('ID'))) ?? [] } : null);
    }

    /** Compare live column metadata against the SDK model for one table. */
    public async schemaDiff(table: TableName) {
        tableSchema(table);
        const result = await this.parameterized.execute(
            "SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'PUBLIC' AND TABLE_NAME = ?", [table]);
        return compareColumns(table, result.rows.map(([name, type, nullable]) => ({ name, type, nullable: nullable === 'YES' })));
    }

    /** Commit a one-row compare-and-swap and invalidate this world's affected caches. */
    private async updateBinaryCell(table: TableName, sql: string, parameters: unknown[]): Promise<void> {
        const connection = this.manager.getConfiguration().connection;
        if (connection.readOnly || !connection.autoCommit) {
            throw new ConfigurationError('Applying a binary edit requires a writable world with auto-commit');
        }
        const result = await this.parameterized.execute(sql, parameters);
        if (result.affectedRows === 0) throw new ConflictError('Binary cell revision changed');
    }

    /** Validate and render a set of known projection identifiers. */
    private static projection<T extends TableName>(table: T, columns: readonly TableColumn<T>[]): string {
        if (!columns.length || new Set(columns).size !== columns.length) throw new ValidationError('columns', columns, 'Expected distinct projection columns');
        return columns.map(name => tableColumn(table, name).name).join(', ');
    }

    /** Clamp public query size through validation rather than truncating silently. */
    private static limit(limit = 100): number {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new ValidationError('limit', limit, 'Expected an integer between 1 and 1000');
        return limit;
    }

    /** Execute and map a validated projection, preserving driver precision. */
    private async runProjection<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], sql: string, parameters: unknown[]
    ): Promise<Array<Pick<TableRows[T], C>>> {
        const result = await this.parameterized.execute(sql,parameters,{batchRows:true});
        return this.mapRows(table,columns,result.rows);
    }

    /** Resolve column conversions once per result and retain exact integer keys. */
    private mapRows<T extends TableName,C extends TableColumn<T>>(table:T,columns:readonly C[],data:unknown[][],
        types = columns.map(name => tableColumn(table, name).type)) {
        const trace=this.parameterized.traces.context.getStore();
        const start=trace?performance.now():0;
        const mapped=data.map(row => Object.fromEntries(columns.map((name, index) => {
            const value = row[index];
            const type = types[index];
            return [name, value === null ? null : type === 'BIGINT' ? String(value) : value];
        })) as Pick<TableRows[T], C>);
        if(trace)trace.mappingMs+=performance.now()-start;
        return mapped;
    }
}

/** Open, use and close a StarMade world. */
export const withDatabase = StarMadeDB.withDatabase;
