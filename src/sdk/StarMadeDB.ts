/** @fileoverview Scoped database access, typed queries and fleet navigation. */
import { performance } from 'node:perf_hooks';
import { DecodeError, type DatabaseProfile } from 'starmade-decoder';
import { HSQLManager, type HSQLManagerConfiguration } from '../core/HSQLManager.js';
import { QueryExecutor } from '../core/modules/query/QueryExecutor.js';
import type { ParameterizedQuery } from '../core/modules/query/ParameterizedQuery.js';
import { ConfigurationError, ConflictError, ValidationError, HSQLDBError, QueryExecutionError } from '../core/errors.js';
import { ControllerClasses, FleetMembersModel, type EntitiesModel, type FleetsModel } from '../tables/index.js';
import { binaryColumn, compareColumns, tableColumn, tableSchema, type BinaryField, type TableName, type TableColumn } from './Catalog.js';
import { snapshotBinaryCell, type BinaryCell, type PreparedBinaryEdit } from './BinaryCell.js';
import { decoderErrorLocation, type SDKDecodeDiagnostic } from './Diagnostics.js';
import { entityColumns, inspectEntityResource, type EntityInspection, type EntityResource } from './EntityInspector.js';
import type { TableRows } from './TableRows.js';

/** Values accepted by the equality filter for each column. */
export type EqualityFilters<T extends TableName> = Partial<{ [K in keyof TableRows[T]]: TableRows[T][K] } >;

/** Typed projection and optional selection criteria. */
export interface SelectOptions<T extends TableName> {
    /** Equality filters applied together. Null uses IS NULL. */
    where?: EqualityFilters<T>;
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

/** An exact SQL BIGINT represented as a decimal string, bigint, or safe integer. */
export type RowId = string | bigint | number;

/** Validate a key and normalize its signed decimal representation without rounding. */
function rowId(input: RowId): string {
    const candidate = typeof input === 'bigint' || Number.isSafeInteger(input) ? String(input) : input;
    if (typeof candidate === 'string' && /^-?\d{1,19}$/.test(candidate)) {
        const key = BigInt(candidate);
        if (key >= -(1n << 63n) && key < (1n << 63n)) return key.toString();
    }
    throw new ValidationError('id', input, 'Expected a signed 64-bit integer ID');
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
    public static async open(config: HSQLManagerConfiguration): Promise<StarMadeDB> {
        const manager = new HSQLManager(config);
        try {
            await manager.initialize();
            const parameterized = manager.getModule<ParameterizedQuery>('parameterized-query');
            if (!parameterized) throw new ConfigurationError('SDK requires parameterized queries');
            const queries = new QueryExecutor();
            await queries.initialize(manager);
            manager.registerModule(queries);
            return new StarMadeDB(manager, queries, parameterized);
        } catch (error) {
            await manager.destroy();
            throw error;
        }
    }

    /** Close the world even when a callback fails. */
    public static async withDatabase<T>(config: HSQLManagerConfiguration, run: (db: StarMadeDB) => Promise<T>): Promise<T> {
        const db = await StarMadeDB.open(config);
        try { return await run(db); }
        finally { await db.close(); }
    }

    /** Release the connection pool and all registered modules. */
    public async close(): Promise<void> {
        await this.manager.destroy();
    }

    /** Get the existing typed controller for a table, initializing it on first use. */
    public async controller<T extends TableName>(table: T): Promise<SDKControllers[T]> {
        tableSchema(table);
        let pending = this.initialized.get(table);
        if (!pending) {
            const controller = new ControllerClasses[table]();
            pending = controller.initialize(this.manager).then(() => controller);
            this.initialized.set(table, pending);
        }
        return await pending as SDKControllers[T];
    }

    /** Select a typed projection with an equality filter, ordering and a bounded limit. */
    public async select<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: SelectOptions<T> = {}
    ): Promise<Array<Pick<TableRows[T], C>>> {
        return (await this.selectWithDiagnostics(table, columns, options)).rows;
    }

    /** Select a projection and return timings and row counts without exposing values. */
    public async selectWithDiagnostics<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: SelectOptions<T> = {}
    ): Promise<{ rows: Array<Pick<TableRows[T], C>>; diagnostic: SDKQueryDiagnostic }> {
        const projection = this.projection(table, columns);
        const limit = this.limit(options.limit);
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
        const order = options.orderBy ? tableColumn(table, options.orderBy).name : undefined;
        const direction = options.direction ?? 'ASC';
        if (direction !== 'ASC' && direction !== 'DESC') throw new ValidationError('direction', direction, 'Expected ASC or DESC');
        const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
        const orderBy = order ? ` ORDER BY ${order} ${direction}` : '';
        return await this.runProjection(table, columns,
            `SELECT ${projection} FROM ${table}${where}${orderBy} LIMIT ?`, [...parameters, limit]);
    }

    /** Read one supported SQL binary cell with a byte revision and a Decoder outcome. */
    public async readBinaryCell(field: BinaryField, id: RowId, profile?: DatabaseProfile): Promise<BinaryCell | null> {
        const { table, column } = binaryColumn(field);
        const result = await this.parameterized.execute(
            `SELECT ${column} FROM ${table} WHERE ID = ?`, [rowId(id)], { batchRows: true });
        const row = result.rows[0];
        return row ? snapshotBinaryCell(field, row[0], profile) : null;
    }

    /**
     * Prepare an edit for a previously observed byte revision. An existing SQL NULL has a null revision.
     * @throws {ConflictError} If the row disappeared or its revision no longer matches.
     * @throws {DecodeError} If the replacement bytes do not decode.
     */
    public async prepareBinaryEdit(field: BinaryField, id: RowId, expectedRevision: string | null,
        replacement: Int8Array | Uint8Array, profile?: DatabaseProfile): Promise<PreparedBinaryEdit> {
        const target = binaryColumn(field);
        const key = rowId(id);
        if (!(replacement instanceof Uint8Array) && !(replacement instanceof Int8Array)) {
            throw new ValidationError('replacement', typeof replacement, 'Expected a byte array');
        }
        const after = snapshotBinaryCell(field, replacement, profile);
        const inspected = after.inspection;
        if (!inspected.ok) {
            throw new DecodeError(inspected.diagnostic.code, 'Invalid replacement bytes', inspected.diagnostic);
        }
        const before = await this.readBinaryCell(field, key, profile);
        if (!before || before.revision !== expectedRevision) throw new ConflictError('Binary cell revision changed');
        const oldBytes = before.bytes === null ? null : Buffer.from(before.bytes);
        const newBytes = Buffer.from(after.bytes);
        return { field, id: key, before, after, apply: () => this.updateBinaryCell(target, key, oldBytes, newBytes) };
    }

    /** Inspect a single entity and optionally open a document chosen by the caller. */
    public async inspectEntity(id: RowId, resource?: EntityResource): Promise<EntityInspection | null> {
        const [entity] = await this.select('ENTITIES', entityColumns, { where: { ID: rowId(id) }, limit: 1 });
        if (!entity) return null;
        return resource ? { entity, resource: await inspectEntityResource(resource) } : { entity };
    }

    /** Read a page ordered by a single integer primary key and return an exact resume token. */
    public async page<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], options: { limit?: number; cursor?: string } = {}
    ): Promise<{ rows: Array<Pick<TableRows[T], C>>; nextCursor?: string }> {
        this.projection(table, columns);
        const { primaryKey } = tableSchema(table);
        if (primaryKey.length !== 1) throw new ConfigurationError('Paging requires a single primary key');
        const key = tableColumn(table, primaryKey[0]);
        if (key.type !== 'BIGINT' && key.type !== 'INTEGER') throw new ConfigurationError('Paging requires an integer primary key');
        const limit = this.limit(options.limit);
        const parameters: unknown[] = [];
        if (options.cursor !== undefined) {
            const match = /^([A-Z_]+):(-?\d{1,19})$/.exec(options.cursor);
            if (match?.[1] !== table) throw new ValidationError('cursor', options.cursor, 'Cursor does not belong to this table');
            parameters.push(match[2]);
        }
        const selection = [...new Set([...columns, key.name as C])];
        const where = parameters.length ? ` WHERE ${key.name} > ?` : '';
        const sql = `SELECT ${this.projection(table, selection)} FROM ${table}${where} ORDER BY ${key.name} LIMIT ?`;
        const { rows } = await this.runProjection(table, selection, sql, [...parameters, limit + 1]);
        const page = rows.slice(0, limit);
        const nextCursor = rows.length > limit ? `${table}:${String(page[limit - 1][key.name as C])}` : undefined;
        return { rows: page.map(row => Object.fromEntries(columns.map(name => [name, row[name]])) as Pick<TableRows[T], C>), nextCursor };
    }

    /** Load fleets in input order and hydrate selected relations with grouped queries. */
    public async findFleets(ids: readonly (number | bigint | string)[], options: FleetLoadOptions = {}): Promise<Array<FleetView | null>> {
        const cap = this.parameterized.getConfiguration()?.maxParametersPerQuery || 100;
        if (!Number.isSafeInteger(cap) || cap < 1) throw new ConfigurationError('Invalid parameter budget');
        const fleets = await (await this.controller('FLEETS')).findByIds(ids);
        const includeEntities = options.include?.includes('members.entity') ?? false;
        const includeMembers = includeEntities || options.include?.includes('members');
        const keys = [...new Set(fleets.flatMap(fleet => fleet ? [String(fleet.get('ID'))] : []))];
        if (!includeMembers) return fleets.map(fleet => fleet ? { fleet } : null);
        const members: FleetMembersModel[] = [];
        for (let offset = 0; offset < keys.length; offset += Math.min(cap, 100)) {
            const chunk = keys.slice(offset, offset + Math.min(cap, 100));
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
    private async updateBinaryCell({ table, column }: ReturnType<typeof binaryColumn>, id: string,
        oldBytes: Buffer | null, newBytes: Buffer): Promise<void> {
        const connection = this.manager.getConfiguration().connection;
        if (connection.readOnly || !connection.autoCommit) {
            throw new ConfigurationError('Applying a binary edit requires a writable world with auto-commit');
        }
        // HSQLDB binary equality can ignore trailing zero padding.
        const predicate = oldBytes === null ? `${column} IS NULL` : `${column} = ? AND OCTET_LENGTH(${column}) = ?`;
        const sql = `UPDATE ${table} SET ${column} = ? WHERE ID = ? AND ${predicate}`;
        const parameters = [newBytes, id, ...(oldBytes === null ? [] : [oldBytes, oldBytes.length])];
        this.queries.clearCache();
        try {
            const result = await this.parameterized.execute(sql, parameters);
            if (result.affectedRows === 0) throw new ConflictError('Binary cell revision changed');
        } finally {
            this.queries.clearCache();
            await this.parameterized.getCacheManager()?.clear(`${table}:*`);
        }
    }

    /** Validate and render a set of known projection identifiers. */
    private projection<T extends TableName>(table: T, columns: readonly TableColumn<T>[]): string {
        if (!columns.length || new Set(columns).size !== columns.length) throw new ValidationError('columns', columns, 'Expected distinct projection columns');
        return columns.map(name => tableColumn(table, name).name).join(', ');
    }

    /** Clamp public query size through validation rather than truncating silently. */
    private limit(limit = 100): number {
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new ValidationError('limit', limit, 'Expected an integer between 1 and 1000');
        return limit;
    }

    /** Execute and map a validated projection, preserving driver precision. */
    private async runProjection<T extends TableName, C extends TableColumn<T>>(
        table: T, columns: readonly C[], sql: string, parameters: unknown[]
    ): Promise<{ rows: Array<Pick<TableRows[T], C>>; diagnostic: SDKQueryDiagnostic }> {
        const start = performance.now();
        const result = await this.parameterized.execute(sql, parameters, { batchRows: true, diagnostics: true });
        const rows = result.rows.map(row => Object.fromEntries(columns.map((name, index) => {
            const value = row[index];
            const type = tableColumn(table, name).type;
            return [name, value === null ? null : type === 'BIGINT' ? String(value) : value];
        })) as Pick<TableRows[T], C>);
        return { rows, diagnostic: { elapsedMs: performance.now() - start, jdbcMs: result.timings!.jdbcMs, poolMs: result.timings!.poolMs,
            rowCount: rows.length, fromCache: Boolean(result.fromCache) } };
    }
}

/** Open, use and close a StarMade world. */
export const withDatabase = StarMadeDB.withDatabase;
