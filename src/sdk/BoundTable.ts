/** @fileoverview Table operations that never leave the transaction lease. */
import {ConfigurationError} from '../core/errors.js';
import {rowId} from '../core/RowId.js';
import type {TransactionContext} from '../core/modules/transactions/TransactionContext.js';
import {tableSchema,tableColumn,type TableName,type TableColumn,type TableKey} from './Catalog.js';
import type {TableRows} from './TableRows.js';
import type {StarMadeDB,SelectOptions} from './StarMadeDB.js';
import {BulkInsertError,insertRows} from './BulkInsert.js';

/** Normalize binary views and signed IDs before sending them to JDBC. */
function binding(table:TableName,name:string,value:unknown){
    const column=tableColumn(table,name);
    if(value===undefined)throw new ConfigurationError('Missing field');
    if(value===null)return null;
    if(column.type==='BIGINT')return rowId(value as string);
    if(ArrayBuffer.isView(value))return Buffer.from(new Uint8Array(value.buffer,value.byteOffset,value.byteLength));
    return value;
}

/** Validate complete key composition in schema order. */
function primary<T extends TableName>(table:T,key:TableKey<T>){
    const names=tableSchema(table).primaryKey;
    if(!names.length||Object.keys(key).length!==names.length)throw new ConfigurationError('Invalid primary key');
    return names.map(name=>binding(table,name,Reflect.get(key,name)));
}

/** Batch preflight for explicitly requested single-column relations. SQL constraints remain authoritative. */
async function references<T extends TableName>(tx:TransactionContext,table:T,rows:readonly Partial<TableRows[T]>[],fields:readonly TableColumn<T>[]){
    for(const field of fields){
        const fk=tableSchema(table).foreignKeys.find(key=>key.columns.length===1&&key.columns[0]===field);
        if(!fk)throw new ConfigurationError('Unknown single-column relationship');
        const keys=new Map<string,number>();
        rows.forEach((row,index)=>{
            const value=row[field];
            if(value==null || field==='PARENT_FLEET'&&String(value)==='-1')return;
            const key=String(binding(table,field,value));
            if(!keys.has(key))keys.set(key,index);
        });
        const values=[...keys.keys()];
        for(let i=0;i<values.length;i+=100){
            const group=values.slice(i,i+100);
            const sql='SELECT '+fk.referencedColumns[0]+' FROM '+fk.referencedTable+' WHERE '+fk.referencedColumns[0]+
                ' IN ('+group.map(()=>'?').join(',')+')';
            const found=new Set((await tx.query(sql,group)).map(([id])=>String(id)));
            for(const key of group)if(!found.has(key))throw new ConfigurationError('Missing '+field+' at index '+keys.get(key));
        }
    }
}

/** Bind projection and mutation methods to one transaction and remember failed batches. */
export function boundTable<T extends TableName>(table:T,tx:TransactionContext,select:StarMadeDB['select'],fail:(error:unknown)=>void){
    const schema=tableSchema(table);
    const where=schema.primaryKey.map(key=>key+'=?').join(' AND ');
    return {
        /** Project only the requested fields using the transaction connection. */
        select:<C extends TableColumn<T>>(columns:readonly C[],options?:SelectOptions<T>)=>select(table,columns,options),
        /** Insert rows after optionally checking distinct non-null foreign keys in bounded groups. */
        async insert<C extends TableColumn<T>>(columns:readonly C[],rows:readonly Pick<TableRows[T],C>[],
            check:readonly C[]=[]){
            try{
                const copy=structuredClone(rows);
                const names=[...columns];
                await references(tx,table,copy as Partial<TableRows[T]>[],[...check]);
                return await insertRows(tx,table,names,copy);
            }catch(error){fail(error);throw error;}
        },
        /** Group adjacent updates of the same shape. Return counts in input order. */
        async update(changes:readonly {key:TableKey<T>;values:Partial<TableRows[T]>}[]){
            try{
                const operations=changes.map(({key,values})=>{
                    const names=Object.keys(values).sort();
                    if(!names.length||names.some(name=>schema.primaryKey.includes(name)))throw new ConfigurationError('Invalid update columns');
                    const args=names.map(name=>binding(table,name,Reflect.get(values,name)));
                    const sql='UPDATE '+table+' SET '+names.map(name=>name+'=?').join(',')+' WHERE '+where;
                    return {sql,args:[...args,...primary(table,key)]};
                });
                const counts=[];
                for(let i=0;i<operations.length;){
                    const start=i,sql=operations[i].sql,parameterSets=[];
                    do{parameterSets.push(operations[i++].args);}
                    while(i<operations.length&&operations[i].sql===sql&&parameterSets.length<1000);
                    try{
                        for(const count of await tx.executeWriteBatch({sql,parameterSets}))counts.push(count===-2?null:count);
                    }catch(error){throw new BulkInsertError(start,i,error);}
                }
                return counts;
            }catch(error){fail(error);throw error;}
        },
        /** Delete one row by full primary key. */
        async delete(key:TableKey<T>){
            return (await tx.execute('DELETE FROM '+table+' WHERE '+where,primary(table,key))).affectedRows;
        }
    };
}
