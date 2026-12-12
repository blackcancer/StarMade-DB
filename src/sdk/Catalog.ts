/** @fileoverview Model schema discovery, binary field descriptions and database drift. */
import { ModelClasses } from '../tables/index.js';
import { ConfigurationError, ValidationError } from '../core/errors.js';
import type { TableRows } from './TableRows.js';
import type { DataType } from '../tables/BaseModel.js';

/** Supported table identifier. */
export type TableName = keyof TableRows;

/** Column identifiers for a particular table. */
export type TableColumn<T extends TableName> = Extract<keyof TableRows[T], string>;

/** Binary layouts and model methods exposed by the explorer. */
const binary = {
    'FLEETS.COMMAND': 'Fleet command (decodeCommand)',
    'FLEETS.SAVED_REMOTES': 'Java boolean map (decodeRemotes)',
    'SYSTEMS.INFOS': 'System sector metadata (decodeStarSystem)',
    'SYSTEMS.RESOURCES': 'System resource density (decodeResources)',
    'TRADE_NODES.ITEMS': 'Trade prices (decodeItems)',
    'SECTORS_ITEMS.ITEMS': 'Free sector items (decodeItems)'
} as const;

/** Exact identifiers of the binary columns with a Decoder codec and a single ID key. */
export type BinaryField = keyof typeof binary;

/** Resolve a known VARBINARY cell location to its fixed SQL identifiers. */
export function binaryColumn(field: BinaryField): { table: TableName; column: string } {
    if (!Object.hasOwn(binary, field)) throw new ConfigurationError('Unsupported binary field');
    const [table, column] = field.split('.');
    return { table: table as TableName, column };
}

/** Return the model contract for an exact, supported table identifier. */
export function tableSchema(table: TableName) {
    if (!Object.hasOwn(ModelClasses, table)) throw new ValidationError('table', table, 'Unknown StarMade table');
    return ModelClasses[table].getSchema();
}

/** Resolve a column to a model definition before using its name in SQL. */
export function tableColumn(table: TableName, name: string) {
    const column = tableSchema(table).columns.find(candidate => candidate.name === name);
    if (!column) throw new ValidationError('column', name, 'Unknown column on selected table');
    return column;
}

/** Describe a column and the foreign keys in which it participates. */
export function explainColumn(table: TableName, name: string) {
    const definition = tableColumn(table, name);
    const layout = binary[`${table}.${name}` as keyof typeof binary];
    return { table, model: ModelClasses[table].name, definition: { ...definition },
        relations: structuredClone(tableSchema(table).foreignKeys.filter(key => key.columns.includes(name))), layout };
}

/** Column metadata returned by HSQLDB INFORMATION_SCHEMA. */
export interface LiveColumn {
    /** SQL column name. */
    name: string;
    /** SQL type name. */
    type: string;
    /** Whether SQL NULL is allowed. */
    nullable: boolean;
}

/** A discrepancy between a live table and its SDK model. */
export interface ColumnDifference {
    /** Column involved in the discrepancy. */
    column: string;
    /** Aspect of the contract that changed. */
    property: 'missing' | 'extra' | 'type' | 'nullable';
    /** Expected model value. */
    expected?: string | boolean;
    /** Observed JDBC metadata value. */
    actual?: string | boolean;
}

/** SQL types accepted by each SDK storage category. */
const storage: Record<DataType, readonly string[]> = {
    BIGINT: ['BIGINT'], INTEGER: ['INTEGER', 'SMALLINT', 'TINYINT'],
    VARCHAR: ['CHARACTER', 'CHARACTER VARYING', 'CHAR', 'VARCHAR'], TEXT: ['ARRAY', 'CLOB', 'CHARACTER LARGE OBJECT', 'VARCHAR', 'CHARACTER VARYING'],
    BOOLEAN: ['BOOLEAN', 'BIT'], TIMESTAMP: ['TIMESTAMP', 'TIMESTAMP WITHOUT TIME ZONE'],
    DECIMAL: ['DECIMAL', 'NUMERIC'], DOUBLE: ['DOUBLE', 'DOUBLE PRECISION', 'REAL', 'FLOAT'],
    BLOB: ['BINARY', 'BINARY VARYING', 'VARBINARY', 'BLOB', 'BINARY LARGE OBJECT']
};

/** Compare a supported table with live column names, type families and declared nullability. */
export function compareColumns(table: TableName, live: readonly LiveColumn[]): ColumnDifference[] {
    const schema = tableSchema(table);
    const actualByName = new Map(live.map(column => [column.name, column]));
    const differences: ColumnDifference[] = [];
    for (const column of schema.columns) {
        const observed = actualByName.get(column.name);
        if (!observed) {
            differences.push({ column: column.name, property: 'missing', expected: column.type });
            continue;
        }
        if (!storage[column.type].includes(observed.type)) {
            differences.push({ column: column.name, property: 'type', expected: column.type, actual: observed.type });
        }
        if (column.nullable !== undefined && observed.nullable !== column.nullable) {
            differences.push({ column: column.name, property: 'nullable', expected: column.nullable, actual: observed.nullable });
        }
        actualByName.delete(column.name);
    }
    for (const column of actualByName.values()) differences.push({ column: column.name, property: 'extra', actual: column.type });
    return differences;
}

/** Complete primary key inferred from the model registry, including composite keys. */
export type TableKey<T extends TableName> = import('./TableRows.js').TableKeys[T];

/** Nonempty column tuple for a reusable named projection. */
export type Projection<T extends TableName> = readonly [TableColumn<T>, ...TableColumn<T>[]];
