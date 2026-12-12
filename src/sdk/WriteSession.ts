/** @fileoverview Transaction-bound, parameterized operations for the SDK. */
import {ConfigurationError} from '../core/errors.js';
import {rowId, type RowId} from '../core/RowId.js';
import type {TransactionContext} from '../core/modules/transactions/TransactionContext.js';
import {boundTable} from './BoundTable.js';
import {insertRows} from './BulkInsert.js';
import type {TableRows} from './TableRows.js';
import type {TableName,TableColumn,TableKey} from './Catalog.js';
import type {StarMadeDB} from './StarMadeDB.js';

import {integer,incrementNPC} from '../core/NpcIncrement.js';

/** Preserve JDBC SUCCESS_NO_INFO as null and reject incomplete or failed batches. */
export function batchCounts(values:ArrayLike<number>,expected:number) {
    if (values.length!==expected) throw new ConfigurationError('Driver returned an incomplete batch');
    return Array.from(values,count=>{
        if (count===-2) return null;
        if (count<0) throw new ConfigurationError('Driver reported a failed batch item');
        return count;
    });
}

/** One observation per distinct sector. Ignore repeated or older observations. */
const observation = `MERGE INTO VISIBILITY V USING (VALUES(CAST(? AS BIGINT),CAST(? AS INTEGER),
    CAST(? AS INTEGER),CAST(? AS INTEGER),CAST(? AS BIGINT))) AS S(I,X,Y,Z,T)
    ON V.ID=S.I AND V.X=S.X AND V.Y=S.Y AND V.Z=S.Z
    WHEN MATCHED AND (V.TIMESTAMP IS NULL OR V.TIMESTAMP<S.T) THEN UPDATE SET TIMESTAMP=S.T
    WHEN NOT MATCHED THEN INSERT (ID,X,Y,Z,TIMESTAMP) VALUES(S.I,S.X,S.Y,S.Z,S.T)`;

/** Bind all operations to the context. Recheck its lifetime on every call. */
export function writeSession(tx:TransactionContext,select:StarMadeDB['select'],fail:(error:unknown)=>void) {
    return {
        select,
        /** Use only transaction-bound reads and writes for the chosen table. */
        controller:<T extends TableName>(table:T)=>boundTable(table,tx,select,fail),
        /** Insert exact projected rows in input order. A failed batch always invalidates this transaction. */
        async insert<T extends TableName,C extends TableColumn<T>>(table:T,columns:readonly C[],
            rows:readonly Pick<TableRows[T],C>[],options?:{chunkSize?:number;signal?:AbortSignal}){
            try{return await insertRows(tx,table,columns,rows,options);}
            catch(error){fail(error);throw error;}
        },
        /** Compare all reviewed fleet fields atomically and update only changed values. */
        async patchFleet(fleet:RowId,expected:Partial<Record<'NAME'|'OWNER',string|null>>,
            replacement:Partial<Record<'NAME'|'OWNER',string|null>>) {
            const id=rowId(fleet);
            const fields=Object.keys(replacement) as ('NAME'|'OWNER')[];
            if(!fields.length||fields.length!==Object.keys(expected).length)throw new ConfigurationError('Mismatched fleet fields');
            const sets:string[]=[],predicates:string[]=[];
            const values:(string|null)[]=[],checks:(string|number)[]=[];
            for(const field of fields){
                if(!['NAME','OWNER'].includes(field)||!Object.hasOwn(expected,field))
                    throw new ConfigurationError('Invalid fleet field');
                const before=expected[field]!,next=replacement[field]!;
                for(const value of [before,next]){
                    if(value!==null && (typeof value!=='string'||value.length>128))
                        throw new ConfigurationError('Invalid fleet value');
                }
                if(before!==next){sets.push(field+'=?');values.push(next);}
                if(before===null)predicates.push(field+' IS NULL');
                else {
                    predicates.push(field+'=? AND CHAR_LENGTH('+field+')=?');
                    checks.push(before,before.length);
                }
            }
            if(sets.length){
                const result=await tx.execute('UPDATE FLEETS SET '+sets.join(',')+' WHERE ID=? AND '+predicates.join(' AND '),
                    [...values,id,...checks]);
                if(result.affectedRows===1)return {status:'updated'} as const;
            }
            const [current]=await select('FLEETS',fields,{where:{ID:id}});
            if(!current)return {status:'missing'} as const;
            const conflicts=fields.filter(field=>current[field]!==expected[field]);
            return conflicts.length?{status:'conflict',fields:conflicts} as const:{status:'unchanged'} as const;
        },
        /** Compare the exact old fleet name before changing only NAME. */
        async renameFleet(fleet:RowId,expected:string|null,next:string|null) {
            const id=rowId(fleet);
            if(next!==null && (typeof next!=='string'||next.length>128))
                throw new ConfigurationError('Invalid fleet name');
            if(expected!==next){
                const predicate=expected===null?'NAME IS NULL':'NAME=? AND CHAR_LENGTH(NAME)=?';
                const parameters=expected===null?[next,id]:[next,id,expected,expected.length];
                const update=await tx.execute('UPDATE FLEETS SET NAME=? WHERE ID=? AND '+predicate,parameters);
                if(update.affectedRows===1) return {status:'updated'} as const;
            }
            const [current]=await select('FLEETS',['NAME'],{where:{ID:id}});
            if(!current) return {status:'missing'} as const;
            if(current.NAME===expected) return {status:'unchanged'} as const;
            return {status:'conflict',field:'NAME',actual:current.NAME} as const;
        },
        /** Preview an ordered chunk of observations strictly older than the cutoff. */
        async expiredObservations(observer:RowId,cutoff:RowId,
            {limit=100,after}:{limit?:number;after?:Pick<TableKey<'VISIBILITY'>,'X'|'Y'|'Z'>}={}) {
            if(!Number.isInteger(limit)||limit<1||limit>1000) throw new ConfigurationError('Invalid cleanup limit');
            const args:(number|string)[]=[rowId(observer),rowId(cutoff)];
            let seek='';
            if(after){
                seek=' AND (X,Y,Z) > (CAST(? AS INTEGER),CAST(? AS INTEGER),CAST(? AS INTEGER))';
                args.push(integer(after.X),integer(after.Y),integer(after.Z));
            }
            const data=await tx.getConnection().execute('SELECT X,Y,Z,TIMESTAMP FROM VISIBILITY WHERE ID=? AND TIMESTAMP<?'+seek+
                ' ORDER BY X,Y,Z LIMIT ?',[...args,limit+1],{batchRows:true});
            const rows:{X:number;Y:number;Z:number;TIMESTAMP:string}[]=data.rows.slice(0,limit).map(([X,Y,Z,t]:[number,number,number,string])=>({X,Y,Z,TIMESTAMP:String(t)}));
            const last=rows[limit-1];
            return {rows,next:data.rows.length>limit?{X:last.X,Y:last.Y,Z:last.Z}:undefined};
        },
        /** Delete only reviewed rows whose timestamp still matches. */
        async removeObservations(observer:RowId,rows:readonly {X:number;Y:number;Z:number;TIMESTAMP:string}[]) {
            if(!rows.length) return [];
            const id=rowId(observer);
            const parameterSets=rows.map(({X,Y,Z,TIMESTAMP})=>[id,integer(X),integer(Y),integer(Z),rowId(TIMESTAMP)]);
            const sql='DELETE FROM VISIBILITY WHERE ID=? AND X=? AND Y=? AND Z=? AND TIMESTAMP=?';
            return batchCounts(await tx.executeWriteBatch({sql,parameterSets}),rows.length);
        },
        /** Return counts in first-occurrence order for distinct coordinates, with null for unknown counts. */
        async observe(observer:RowId,sectors:readonly {x:number;y:number;z:number}[],time:RowId) {
            const id=rowId(observer), timestamp=rowId(time);
            const sets=new Map<string,(number|string)[]>();
            for(const {x,y,z} of sectors){
                const coords=[integer(x),integer(y),integer(z)];
                sets.set(coords.join(','),[id,...coords,timestamp]);
            }
            const values=[...sets.values()];
            const counts:(number|null)[]=[];
            for(let i=0;i<values.length;i+=100){
                const chunk=values.slice(i,i+100);
                const result=await tx.executeWriteBatch({sql:observation,parameterSets:chunk});
                counts.push(...batchCounts(result,chunk.length));
            }
            return counts;
        },
        /** Increment one spawn counter using the full system key in a single database statement. */
        async incrementNPC(key:TableKey<'NPC_STATS'>,counter:'FLEET_SPAWNS'|'ENTITY_SPAWNS',amount=1) {
            await incrementNPC(tx,key,counter,amount);
        }
    };
}

/** Operations valid only during the awaited atomic callback. */
export type WriteSession = ReturnType<typeof writeSession>;
