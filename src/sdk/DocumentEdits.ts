/** @fileoverview Stage Decoder model edits against exact original file bytes. */
import {
    DecodeError, describeBlockDefinition, documentRevision, openDocument, prepareInventoryPatch,
    replaceTagAt, tagAt, validateBlockDefinitionUpdate, type BlockDefinition, type BlockDefinitionFields,
    type BlockDefinitionUpdate, type InventorySlotEdit,
    type OpenDocumentOptions, type PreparedPatch, type Tag, type TagPath
} from 'starmade-decoder';
import { diagnosticLocation, type SDKDecodeDiagnostic } from './Diagnostics.js';

/** Snapshot an already serialized edit and guard it with the original file revision. */
function stageDocument<C>(source: Uint8Array, output: Buffer, changes: readonly C[]): PreparedPatch<Uint8Array, C> {
    const expectedRevision = documentRevision(source);
    return {
        expectedRevision, changes,
        apply(current) {
            if (documentRevision(current) !== expectedRevision) throw new DecodeError('E_CONFLICT', 'Document revision changed');
            return Buffer.from(output);
        }
    };
}

/** A Tag replacement at the original wire position. */
export interface EntityTagChange {
    /** Zero-based wire indices of the replaced Tag. */
    readonly path: TagPath;
    /** Tag at the selected position in the original document. */
    readonly before: Tag;
    /** Replacement with the original wire name and type. */
    readonly after: Tag;
}

/** Replace one Tag in a Tag document, keeping its envelope and other fields. */
export function prepareEntityTagEdit(source: Uint8Array, path: TagPath, replacement: Tag,
    options: Omit<OpenDocumentOptions<'tag'>, 'format'> = {}): PreparedPatch<Uint8Array, EntityTagChange> {
    const { document } = openDocument(source, { ...options, format: 'tag' });
    const updated = replaceTagAt(document.root, path, replacement, options.tags);
    const output = document.toBuffer(updated);
    const changes = output.equals(source) ? [] : [{
        path: [...path], before: tagAt(document.root, path)!, after: tagAt(updated, path)!
    }];
    return stageDocument(source, output, changes);
}

/** Preview slot changes and stage an exact-byte patch for a player-state file. */
export function preparePlayerInventoryEdit(source: Uint8Array, edits: Iterable<InventorySlotEdit>,
    options: Omit<OpenDocumentOptions<'player-state'>, 'format'> & { maxEdits?: number } = {}) {
    const { document } = openDocument(source, { ...options, format: 'player-state' });
    const inventory = document.inventory;
    const patch = prepareInventoryPatch(inventory, edits, options.maxEdits);
    const output = patch.changes.length ? document.withInventory(patch.apply(inventory)).toBuffer() : Buffer.from(source);
    return stageDocument(source, output, patch.changes);
}

/** Validated before/after fields, or every invalid field reported by Decoder. */
export type BlockDefinitionEditInspection =
    | { readonly ok: true; readonly before: BlockDefinitionFields; readonly after: BlockDefinitionFields }
    | { readonly ok: false; readonly diagnostics: readonly SDKDecodeDiagnostic[] };

/** Preview an individual catalogue edit with field-level diagnostics suitable for a developer tool. */
export function inspectBlockDefinitionEdit(block: BlockDefinition, update: BlockDefinitionUpdate): BlockDefinitionEditInspection {
    const result = validateBlockDefinitionUpdate(block, update);
    if (!result.ok) return { ok: false, diagnostics: result.diagnostics.map(diagnosticLocation) };
    return { ok: true, before: describeBlockDefinition(block), after: describeBlockDefinition(result.value) };
}
