import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    BlockConfig, BlockDefinition, Inventory, ItemStack, RawElement, Tag, Tags, TagType, type BufferReader,
    documentRevision, emptySegment, emptySmd3File, openDocument, setBlock, writeSmd3, writeTo
} from 'starmade-decoder';
import * as resources from '../../src/sdk/EntityInspector.js';
import * as edits from '../../src/sdk/DocumentEdits.js';

describe('SDK entity resources and document edits', () => {
    it('inspects blueprint metadata first, diagnoses references and plans named block translations', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'db-blueprint-'));
        const segment = emptySegment();
        setBlock(segment, 0, 0, 0, { type: 11, hp: 127, orientation: 0, active: false });
        const bytes = writeSmd3({ ...emptySmd3File(), segments: [segment] });
        try {
            const region = join(directory, 'DATA', 'Ship.0.0.0.smd3');
            await mkdir(join(directory, 'DATA'));
            await writeFile(join(directory, 'header.smbph'), Buffer.alloc(36));
            await writeFile(region, Buffer.of(255));
            const manifest = await resources.inspectEntityResource({ kind: 'blueprint-manifest', source: directory });
            assert.equal(manifest.ok && manifest.kind, 'blueprint-manifest');
            if (manifest.ok && manifest.kind === 'blueprint-manifest') {
                assert.equal(manifest.value.end.status, 'complete');
                assert.equal(manifest.value.end.segments, 0);
                assert.ok(manifest.value.entities[0].resources?.some(path => path.endsWith('Ship.0.0.0.smd3')));
            }

            const bad = await resources.inspectEntityResource({ kind: 'blueprint-check', source: directory, options: { format: 'blueprint-folder' } });
            assert.equal(bad.ok, false);
            await writeFile(region, bytes);
            const sourceConfig = BlockConfig.fromBlocks([BlockDefinition.create({ id: 11, name: 'Hull', xmlTypeName: 'HULL' })]);
            const targetConfig = BlockConfig.fromBlocks([BlockDefinition.create({ id: 12, name: 'Hull', xmlTypeName: 'HULL' })]);
            const checked = await resources.inspectEntityResource({
                kind: 'blueprint-check', source: directory, options: { format: 'blueprint-folder' },
                references: { config: targetConfig }, remap: { source: { config: sourceConfig }, target: { config: targetConfig } }
            });
            assert.equal(checked.ok && checked.kind, 'blueprint-check');
            if (checked.ok && checked.kind === 'blueprint-check') {
                assert.ok(checked.value.issues.some(issue => issue.code === 'header-count' && issue.actual === 1));
                assert.ok(checked.value.issues.some(issue => issue.code === 'unknown-block' && issue.blockType === 11));
                assert.deepEqual(checked.value.remap, [{ sourceId: 11, name: 'HULL', status: 'matched', targetId: 12 }]);
            }
            const noRemap = await resources.inspectEntityResource({ kind: 'blueprint-check', source: directory });
            assert.equal(noRemap.ok && noRemap.kind === 'blueprint-check' && noRemap.value.remap, undefined);
            const wrongFormat = await resources.inspectEntityResource({
                kind: 'blueprint-check', source: Buffer.alloc(8), options: { filename: 'world.seed' }
            });
            assert.equal(!wrongFormat.ok && wrongFormat.diagnostic.code, 'E_UNSUPPORTED');
            const capped = await resources.inspectEntityResource({
                kind: 'blueprint-check', source: directory, references: { maxIssues: 0 }
            });
            assert.equal(!capped.ok && capped.diagnostic.code, 'E_LIMIT');

            const geometry = await resources.inspectEntityResource({ kind:'geometry', source:region, scope:'ship' });
            assert.ok(geometry.ok && geometry.kind === 'geometry');
            assert.equal(geometry.value.segments.size,1);
            assert.equal(geometry.update.kind,'full');
            const again = await resources.inspectEntityResource({kind:'geometry',source:region,scope:'ship',
                previous:geometry.value, receiverId:geometry.value.id});
            assert.ok(again.ok && again.kind === 'geometry' && again.update.kind === 'delta');
            assert.equal(again.update.patches.length,0);
            const missing = await resources.inspectEntityResource({kind:'geometry',source:region+'.missing',scope:'ship'});
            assert.equal(missing.ok,false);
            await assert.rejects(()=>resources.inspectEntityResource({kind:'geometry',source:region,scope:'ship',
                options:{signal:AbortSignal.abort()}}),{name:'AbortError'});

            const slot = Array.from({ length: 4096 }, (_, index) => index).find(index => bytes.readInt16BE(4 + index * 4))!;
            const calls: number[][] = [];
            const source = { size: bytes.length, async readAt(offset: number, length: number) {
                calls.push([offset, length]);
                return bytes.subarray(offset, offset + length);
            } };
            const selected = await resources.inspectEntityResource({ kind: 'smd3-slot', source, slot });
            assert.equal(selected.ok && selected.kind === 'smd3-slot' && selected.value?.slot, slot);
            assert.equal(calls.length, 2);
            assert.equal(calls[0][1], 16388);
            assert.ok(calls[1][1] < bytes.length);
            const empty = await resources.inspectEntityResource({ kind: 'smd3-slot', source, slot: slot ^ 1 });
            assert.equal(empty.ok && empty.kind === 'smd3-slot' && empty.value, null);
            const wrong = await resources.inspectEntityResource({ kind: 'smd3-slot', source, slot: 4096 });
            assert.equal(!wrong.ok && wrong.diagnostic.code, 'E_RANGE');
            const io = { ...source, async readAt() { throw new Error('confidential path'); } };
            const failure = await resources.inspectEntityResource({ kind: 'smd3-slot', source: io, slot });
            assert.equal(!failure.ok && failure.diagnostic.code, 'E_IO');
            assert.ok(!JSON.stringify(failure).includes('confidential path'));
            const signal = new AbortController().signal;
            const stillFailed = await resources.inspectEntityResource({ kind: 'smd3-slot', source: io, slot, options: { signal } });
            assert.equal(!stillFailed.ok && stillFailed.diagnostic.code, 'E_IO');
            const abort = new AbortController();
            abort.abort();
            await assert.rejects(() => resources.inspectEntityResource({ kind: 'smd3-slot', source, slot, options: { signal: abort.signal } }), { name: 'AbortError' });
        } finally { await rm(directory, { recursive: true, force: true }); }
    });

    it('enumerates ordered Tag paths with factories scoped to one inspection', async () => {
        const root = Tags.struct(null, [new Tag(TagType.SERIALIZABLE, null, new RawElement(42, Buffer.of(19))), Tags.int(null, 2)]);
        const source = writeTo(root);
        const factories = new Map([[42, { create: (reader: BufferReader) => new RawElement(42, reader.readBytes(1)) }]]);
        const opened = await resources.inspectEntityResource({ source, options: { format: 'tag', tags: { factories } }, tagPaths: { maxNodes: 3 } });
        assert.deepEqual(opened.ok && opened.kind === 'document' && opened.tags?.map(({ path }) => path), [[], [0], [1]]);
        const missingFactory = await resources.inspectEntityResource({ kind: 'document', source, options: { format: 'tag' } });
        assert.equal(!missingFactory.ok && missingFactory.diagnostic.code, 'E_UNSUPPORTED');
        const capped = await resources.inspectEntityResource({ source, options: { format: 'tag', tags: { factories } }, tagPaths: { maxNodes: 1 } });
        assert.equal(!capped.ok && capped.diagnostic.code, 'E_LIMIT');
        const unsupported = await resources.inspectEntityResource({ source: Buffer.alloc(8), options: { format: 'seed' }, tagPaths: {} });
        assert.equal(!unsupported.ok && unsupported.diagnostic.code, 'E_UNSUPPORTED');
        const edit = edits.prepareEntityTagEdit(source, [1], Tags.int(null, 9), { tags: { factories } });
        assert.equal(openDocument(edit.apply(source), { format: 'tag', tags: { factories } }).document.root.getStruct()[1].getInt(), 9);
    });

    it('stages a byte-revision patch for an ordered Tag and rejects stale input', () => {
        const original = writeTo(Tags.struct('root', [Tags.int('duplicate', 1), Tags.int('duplicate', 2)]));
        const candidate = Buffer.from(original);
        const plan = edits.prepareEntityTagEdit(candidate, [1], Tags.int('ignored', 3));
        assert.equal(plan.expectedRevision, documentRevision(original));
        assert.equal(plan.changes[0].before.getInt(), 2);
        assert.equal(plan.changes[0].after.name, 'duplicate');
        candidate.fill(0);
        const updated = plan.apply(original);
        assert.deepEqual(openDocument(updated, { format: 'tag' }).document.root.getStruct().slice(0, 2).map(tag => tag.getInt()), [1, 3]);
        assert.throws(() => plan.apply(updated), { code: 'E_CONFLICT' });
        updated.fill(0);
        assert.notDeepEqual(plan.apply(original), updated);
        assert.throws(() => edits.prepareEntityTagEdit(original, [2], Tags.int(null, 3)), { code: 'E_RANGE' });
        assert.throws(() => edits.prepareEntityTagEdit(original, [1], Tags.byte(null, 3)), { code: 'E_FORMAT' });
        assert.deepEqual(edits.prepareEntityTagEdit(original, [1], Tags.int(null, 2), {}).changes, []);
    });

    it('guards a player inventory edit by source revision and validates catalogue fields', () => {
        const player = writeTo(Tags.struct('PlayerState', [Tags.int(null, 12), Tags.vector3f(null, 1, 2, 3), Inventory.EMPTY.toTag()]));
        const inventory = edits.preparePlayerInventoryEdit(player, [{ slot: 2, item: new ItemStack(2, 5, 3) }]);
        assert.equal(inventory.changes[0].after?.count, 3);
        assert.equal(inventory.expectedRevision, documentRevision(player));
        const candidate = inventory.apply(player);
        const saved = openDocument(candidate, { format: 'player-state' }).document;
        assert.equal(saved.credits, 12n);
        assert.equal(saved.inventory.get(2)?.type, 5);
        assert.throws(() => inventory.apply(candidate), { code: 'E_CONFLICT' });
        assert.deepEqual(edits.preparePlayerInventoryEdit(player, [], {}).apply(player), player);

        const block = BlockDefinition.create({ id: 5, name: 'Hull' });
        const catalogue = edits.inspectBlockDefinitionEdit(block, { name: 'New hull' });
        assert.ok(catalogue.ok);
        assert.equal(catalogue.before.name, 'Hull');
        assert.equal(catalogue.after.name, 'New hull');
        const invalid = edits.inspectBlockDefinitionEdit(block, { hp: -1, name: '' });
        assert.ok(!invalid.ok);
        assert.deepEqual(invalid.diagnostics.map(item => [item.field, item.code]), [['hp', 'E_RANGE'], ['name', 'E_FORMAT']]);
    });
});
