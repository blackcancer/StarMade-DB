/** @fileoverview Stable structural metadata for offline comparison. */
import type { ParameterizedQuery } from '../core/modules/query/ParameterizedQuery.js';
import { ConfigurationError } from '../core/errors.js';

/** Convert a nullable JDBC metadata number to an exact decimal string. */
function numeric(value: unknown) {
    return value == null ? null : String(value);
}

/** Read the PUBLIC schema without fetching application rows or volatile cardinality estimates. */
export async function collectSchema(driver: ParameterizedQuery) {
    const read = async (sql:string) => (await driver.execute(sql,[],{batchRows:true,exactValues:true})).rows;
    const columns = await read(`SELECT TABLE_NAME,COLUMN_NAME,ORDINAL_POSITION,DATA_TYPE,IS_NULLABLE,
        CHARACTER_MAXIMUM_LENGTH,NUMERIC_PRECISION,NUMERIC_SCALE,COLUMN_DEFAULT
        FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='PUBLIC' ORDER BY TABLE_NAME,ORDINAL_POSITION`);
    const keys = await read(`SELECT K.TABLE_NAME,K.CONSTRAINT_NAME,C.CONSTRAINT_TYPE,K.ORDINAL_POSITION,
        K.COLUMN_NAME,U.TABLE_SCHEMA,U.TABLE_NAME,U.COLUMN_NAME,R.UPDATE_RULE,R.DELETE_RULE
        FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE K
        JOIN INFORMATION_SCHEMA.TABLE_CONSTRAINTS C ON C.CONSTRAINT_SCHEMA=K.CONSTRAINT_SCHEMA
        AND C.CONSTRAINT_NAME=K.CONSTRAINT_NAME
        LEFT JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS R ON R.CONSTRAINT_SCHEMA=K.CONSTRAINT_SCHEMA
        AND R.CONSTRAINT_NAME=K.CONSTRAINT_NAME
        LEFT JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE U ON U.CONSTRAINT_SCHEMA=R.UNIQUE_CONSTRAINT_SCHEMA
        AND U.CONSTRAINT_NAME=R.UNIQUE_CONSTRAINT_NAME AND U.ORDINAL_POSITION=K.POSITION_IN_UNIQUE_CONSTRAINT
        WHERE K.TABLE_SCHEMA='PUBLIC' ORDER BY K.TABLE_NAME,K.CONSTRAINT_NAME,K.ORDINAL_POSITION`);
    const indexes = await read(`SELECT TABLE_NAME,INDEX_NAME,COLUMN_NAME,ORDINAL_POSITION,NON_UNIQUE,ASC_OR_DESC
        FROM INFORMATION_SCHEMA.SYSTEM_INDEXINFO WHERE TABLE_SCHEM='PUBLIC'
        ORDER BY TABLE_NAME,INDEX_NAME,ORDINAL_POSITION`);
    return {
        version: 1 as const,
        columns: columns.map(([table,column,position,type,nullable,length,precision,scale,defaultValue])=>({
            table,column,position:String(position),type,nullable:nullable==='YES',
            length:numeric(length),precision:numeric(precision),scale:numeric(scale),...(defaultValue==null?{}:{defaultValue:String(defaultValue)})
        })),
        keys: keys.map(([table,name,type,position,column,targetSchema,target,targetColumn,update,remove])=>({
            table,name,type,position:String(position),column,targetSchema,target,targetColumn,update,remove
        })),
        indexes: indexes.map(([table,name,column,position,nonUnique,direction])=>({
            table,name,column,position:String(position),nonUnique,direction
        }))
    };
}

/** Versioned structural snapshot, excluding table contents and capture time. */
export type SchemaSnapshot = Awaited<ReturnType<typeof collectSchema>>;

/** Compare captured metadata in canonical query order. Changed rows appear on both sides. */
export function diffSchema(before:SchemaSnapshot,after:SchemaSnapshot) {
    if(before.version!==1 || after.version!==1) throw new ConfigurationError('Unsupported schema version');
    return (['columns','keys','indexes'] as const).flatMap(section=>{
        const prior = new Set(before[section].map(row=>JSON.stringify(row)));
        const current = new Set(after[section].map(row=>JSON.stringify(row)));
        const removed = before[section].filter(row=>!current.has(JSON.stringify(row)));
        const added = after[section].filter(row=>!prior.has(JSON.stringify(row)));
        return removed.length || added.length ? [{section,removed,added}] : [];
    });
}

/** Highlight potential data loss separately from structural changes requiring review. */
export function assessSchema(before:SchemaSnapshot,after:SchemaSnapshot){
    const changes=diffSchema(before,after);
    const ranks=['TINYINT','SMALLINT','INTEGER','BIGINT'];
    const narrowing=before.columns.filter(old=>{
        const next=after.columns.find(row=>row.table===old.table&&row.column===old.column);
        if(!next||old.nullable&&!next.nullable)return true;
        if(old.type!==next.type)return ranks.indexOf(old.type)<0||ranks.indexOf(next.type)<ranks.indexOf(old.type);
        return (old.length!==null&&next.length!==null&&BigInt(next.length)<BigInt(old.length))||
            (old.precision!==null&&next.precision!==null&&(
                Number(next.scale)<Number(old.scale)||
                Number(next.precision)-Number(next.scale)<Number(old.precision)-Number(old.scale)));
    });
    return {changes,narrowing};
}
