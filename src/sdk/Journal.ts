/** @fileoverview Decode HSQLDB 2.3 text journal records without evaluating SQL. */
import {tableSchema, type TableName} from './Catalog.js';

/** Net effect on one numeric primary key within a committed transaction. */
export interface RowChange {
    /** Selected SDK table. */
    table: TableName;
    /** Delete followed by insert on the same key is an update. */
    type: 'insert' | 'update' | 'delete';
    /** Decimal components preserve signed BIGINT values. */
    key: Readonly<Record<string,string>>;
}

/** A confirmed transaction or an instruction to refresh all subscribed tables. */
export type ChangeBatch =
    | {type:'commit'; changes:readonly RowChange[]}
    | {type:'resync'; tables:readonly TableName[]; reason:'gap' | 'reconnected' | 'unsupported'};

/** Split unquoted top-level fields, respecting SQL strings, arrays and type arguments. */
function fields(text:string){
    const values:string[]=[];
    let depth=0, quoted=false, start=0;
    for(let i=0;i<text.length;i++){
        const c=text[i];
        if(c==="'") quoted=!quoted;
        if(quoted) continue;
        if(c==='('||c==='[') depth++;
        if(c===')'||c===']') depth--;
        if(c===',' && !depth){
            values.push(text.slice(start,i));
            start=i+1;
        }
    }
    values.push(text.slice(start));
    return quoted || depth ? [] : values;
}

/** Recover StarMade's initial PUBLIC definitions before the first checkpoint.
 * Only accept complete records from the initial schema setup. Fail closed on
 * repeated definitions or unsupported schema changes in the sampled prefix.
 */
function initialDefinitions(prefix:string){
    const definitions=new Map<string,string>();
    let active=false;
    const lines=prefix.split('\n');
    lines.pop();
    for(const raw of lines){
        const line=raw.replace(/\r$/,'').toUpperCase();
        if(/^(?:\/\*C\d+\*\/|SET SCHEMA )/.test(line)){
            active=/^(?:\/\*C\d+\*\/)?SET SCHEMA PUBLIC$/.test(line);
            continue;
        }
        if(!active) continue;
        const create=/^CREATE CACHED TABLE (\w+)\((.*)\)$/.exec(line);
        if(create){
            if(definitions.has(create[1])) return '';
            definitions.set(create[1],'CREATE CACHED TABLE PUBLIC.'+create[1]+'('+create[2]+')');
        }else if(!/^(?:SET (?:DATABASE|FILES) |CREATE (?:UNIQUE )?INDEX |ALTER TABLE \w+ ADD CONSTRAINT |INSERT INTO |DELETE FROM |COMMIT$)/.test(line)) return '';
    }
    return [...definitions.values()].join('\n');
}

/** Resolve physical INSERT order from the checkpoint, never from model order. */
function layouts(script:string){
    const columns=new Map<string,string[]>();
    for(const match of script.matchAll(/^CREATE (?:CACHED|MEMORY) TABLE PUBLIC\.(\w+)\((.*)\)$/gm)){
        columns.set(match[1],fields(match[2]).map(field=>field.trim().split(' ')[0]).filter(name=>!['PRIMARY','CONSTRAINT','UNIQUE','FOREIGN','CHECK'].includes(name)));
    }
    return columns;
}

/** Parse key equalities or positional literals. Ambiguous layouts require a refresh. */
function keyOf(table:TableName,columns:string[],insert:boolean,text:string){
    const values=insert ? fields(text) : text.split(' AND ');
    if(insert && values.length!==columns.length) return;
    const key:Record<string,string>={};
    for(const name of tableSchema(table).primaryKey){
        const value=insert ? values[columns.indexOf(name)] : values.find(v=>v.startsWith(name+'='))?.slice(name.length+1);
        if(!/^-?\d{1,20}$/.test(String(value))) return;
        key[name]=value!;
    }
    return key;
}

/** Collect HSQLDB's serialized commit records. Discard incomplete transactions on session switches. */
export class Journal {
    /** Physical column names by table. */
    private readonly columns:Map<string,string[]>;
    /** Transaction-local net effects, bounded even when a writer streams huge batches. */
    private readonly pending=new Map<string,RowChange>();
    /** Incomplete or unrecognized transaction. */
    private uncertain:boolean;
    /** Schema selected by the current HSQLDB session. */
    private publicSchema=true;
    /** Pending text between reads. */
    private partial='';
    /** Start at a known boundary or discard the first incomplete transaction. */
    constructor(private readonly tables:readonly TableName[],script:string,uncertain:boolean,prefix=''){
        this.columns=layouts(script);
        if(!this.columns.size) this.columns=layouts(initialDefinitions(prefix));
        this.uncertain=uncertain;
    }

    /** Consume complete lines only, keeping at most one MiB of incomplete text. */
    feed(chunk:string){
        const lines=(this.partial+chunk).split('\n');
        this.partial=lines.pop()!;
        if(this.partial.length>1048576){
            this.partial='';
            this.uncertain=true;
        }
        const batches:ChangeBatch[]=[];
        for(const raw of lines){
            const line=raw.replace(/\r$/,'');
            if(line.startsWith('/*C')){
                if(this.pending.size) this.uncertain=true;
                this.publicSchema=true;
            }
            const sql=line.replace(/^\/\*C\d+\*\//,'');
            if(sql==='COMMIT'||sql==='ROLLBACK'){
                if(sql==='COMMIT'){
                    if(this.uncertain) batches.push({type:'resync',tables:this.tables,reason:'unsupported'});
                    else if(this.pending.size) batches.push({type:'commit',changes:[...this.pending.values()]});
                }
                this.pending.clear();
                this.uncertain=false;
            }else if(sql.startsWith('SET SCHEMA ')){
                this.publicSchema=sql==='SET SCHEMA PUBLIC';
            }else if(this.publicSchema){
                this.record(sql);
            }
        }
        return batches;
    }

    /** Fold row pairs by key and degrade unsupported statements to a resync. */
    private record(sql:string){
        const match=/^(?:INSERT INTO (\w+) VALUES\((.*)\)|DELETE FROM (\w+) WHERE (.*))$/.exec(sql);
        if(!match){
            this.uncertain=true;
            return;
        }
        const table=(match[1]??match[3]) as TableName;
        if(!this.tables.includes(table)) return;
        const insert=Boolean(match[1]);
        const key=keyOf(table,this.columns.get(table)??[],insert,match[2]??match[4]);
        if(!key||this.pending.size>=4096){
            this.uncertain=true;
            return;
        }
        const id=table+JSON.stringify(key);
        const previous=this.pending.get(id);
        if(!insert && previous?.type==='insert') this.pending.delete(id);
        else this.pending.set(id,{table,key,type:insert ? previous ? 'update' : 'insert' : 'delete'});
    }
}
