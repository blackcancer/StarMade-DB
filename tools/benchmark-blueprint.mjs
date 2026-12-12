/** Compare repeated parsing and isolated reuse on a generated Decoder archive. */
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,renameSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RawElement,Tag,TagType,Tags,writeTo,BlueprintDocument,emptySegment,emptySmd3File,setBlock,writeSmd3,documentRevision} from 'starmade-decoder';

const directory=mkdtempSync(join(tmpdir(),'sdk-blueprint-'));
try{
    const folder=join(directory,'Ship');
    mkdirSync(join(folder,'DATA'),{recursive:true});
    const segment=emptySegment();
    setBlock(segment,0,0,0,{type:11,hp:127,orientation:0,active:false});
    writeFileSync(join(folder,'header.smbph'),Buffer.alloc(36));
    writeFileSync(join(folder,'DATA','Ship.0.0.0.smd3'),writeSmd3({...emptySmd3File(),segments:[segment]}));
    const file=join(directory,'Ship.sment');
    const original=BlueprintDocument.fromFolder(folder).toBuffer();
    writeFileSync(file,original);
    let revision,document,parses=0;
    /** Keep only a private document and invalidate on any byte change or custom read option. */
    function inspect(reuse,options){
        const bytes=readFileSync(file);
        const key=documentRevision(bytes);
        if(!reuse||options||key!==revision){
            const parsed=BlueprintDocument.fromSment(bytes,options);
            parses++;
            if(!reuse||options)return parsed.toBuffer();
            document=parsed;
            revision=key;
        }
        return document.toBuffer();
    }
    for(let i=-1;i<7;i++){
        for(const reuse of i%2?[true,false]:[false,true]){
            revision=undefined;
            parses=0;
            const start=performance.now();
            for(let j=0;j<20;j++)assert.deepEqual(inspect(reuse),original);
            assert.equal(parses,reuse?1:20);
            if(i>=0)console.log(JSON.stringify({reuse,parses,ms:performance.now()-start}));
        }
    }
    const before=parses;
    assert.deepEqual(inspect(true,{tagFactories:new Map()}),original);
    assert.equal(parses,before+1);
    const custom=writeTo(Tags.struct(null,[Tags.struct(null,[]),new Tag(TagType.SERIALIZABLE,null,new RawElement(42,Buffer.of(19)))]));
    writeFileSync(join(folder,'meta.smbpm'),Buffer.concat([Buffer.of(0,0,0,0,2),custom]));
    let calls=0;
    const options={tagFactories:new Map([[42,{create(reader){
        calls++;
        return new RawElement(42,reader.readBytes(1));
    }}]])};
    const customArchive=BlueprintDocument.fromFolder(folder,options).toBuffer();
    writeFileSync(file,customArchive);
    assert.throws(()=>inspect(true),{code:'E_UNSUPPORTED'});
    calls=0;
    assert.deepEqual(inspect(true,options),customArchive);
    assert.ok(calls>0);
    assert.throws(()=>inspect(true),{code:'E_UNSUPPORTED'});
    const inode=statSync(file).ino;
    writeFileSync(file+'.new',Buffer.from('bad archive'));
    renameSync(file+'.new',file);
    assert.notEqual(statSync(file).ino,inode);
    assert.throws(()=>inspect(true));
    writeFileSync(file,original);
    assert.deepEqual(inspect(true),original);
}finally{rmSync(directory,{recursive:true,force:true});}
