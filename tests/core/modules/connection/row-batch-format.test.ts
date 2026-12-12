import { strict as assert } from 'node:assert';
import { readerReason, createRowBatchReader } from '../../../../src/core/modules/connection/JDBCRowBatch.js';

describe('JDBC block projection compatibility', () => {
    it('falls back for duplicate, missing, empty and unsupported metadata', () => {
        assert.equal(readerReason([{label:'X',type:{name:'Int'}}],true,true,true),'block');
        assert.equal(readerReason([],false,false,false),'disabled');
        assert.equal(readerReason([],true,false,false),'missing-helper');
        assert.equal(readerReason([],true,true,false),'unsupported-layout');
        assert.equal(readerReason([{label:'X'},{label:'x'}],true,true,false),'duplicate-label');
        assert.equal(readerReason([{label:'X',type:{name:'String'}}],true,true,false),'block');
        const column = (label: string, name: string) => ({label, type: {name}});
        assert.equal(typeof createRowBatchReader([column('A','Int'),column('a','Int')],true),'function');
        for (const columns of [
            [], [{label:'MISSING'}], [column('A', 'String'), column('a', 'Int')],
            [column('', 'String')], [column('A', 'vendor-specific')]
        ]) assert.equal(createRowBatchReader(columns), undefined);
    });
});

describe('JDBC frame integrity', () => {
    it('rejects stale helpers, mismatched layouts, invalid markers, lengths and truncation', async () => {
        const {decodeRowBatch} = await import('../../../../src/core/modules/connection/JDBCRowBatch.js');
        const read = (type:string, hex:string, rows=1) => decodeRowBatch(Buffer.concat([
            Buffer.from('SMR1'+type), Buffer.from(hex,'hex'), Buffer.from([0,0,0,rows])
        ]).toString('base64'),type,2);
        assert.deepEqual(read('i','00'),[[null]]);
        assert.throws(()=>decodeRowBatch('', 'i',1),/header/);
        assert.throws(()=>decodeRowBatch(Buffer.from('SMR2i0000').toString('base64'),'i',1),/header/);
        assert.throws(()=>decodeRowBatch(Buffer.from('SMR1b0000').toString('base64'),'i',1),/header/);
        assert.throws(()=>read('b','02'),/row 0.*column 0/);
        assert.throws(()=>read('H','02'),/column 0/);
        assert.throws(()=>read('x','fffffffe'),/length/);
        assert.throws(()=>read('s','000000020001'),/length/);
        assert.throws(()=>read('x','00000002ff'),/length/);
        assert.throws(()=>read('i','01ff'),/column 0/);
        assert.throws(()=>read('b','',3),/count/);
        assert.throws(()=>read('b','0000'),/trailing/);
    });
});
