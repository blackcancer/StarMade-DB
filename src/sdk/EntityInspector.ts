/** @fileoverview Pair an entity row with an explicitly chosen Decoder document. */
import {
    captureGeometry, diffGeometry, streamGeometry, type GeometryOptions, type GeometryRevision, type GeometryUpdate,
    DecodeError, decodeDiagnostic, inspectBlueprint, openDocument, planBlockIdRemap, readSmd3SegmentAt, tryOpenDocument,
    validateBlueprintReferences, walkTags, TagDocument, type BlockIdResolution, type BlockIdTable, type BlueprintManifest,
    type BlueprintManifestOptions, type BlueprintReferenceIssue, type OpenDocumentOptions, type OpenedDocument,
    type RandomAccessSource, type Smd3StreamOptions, type Smd3StreamSegment, type TagPathEntry, type TagReadOptions
} from 'starmade-decoder';
import { diagnosticLocation, type SDKDecodeDiagnostic } from './Diagnostics.js';
import type { TableRows } from './TableRows.js';

/** Columns used by the inspector in all supported worlds. */
export const entityColumns = ['ID', 'UID', 'NAME', 'TYPE', 'X', 'Y', 'Z', 'FACTION'] as const;

/** Local path or in-memory bytes provided by the caller, with Decoder budgets and factories. */
export interface EntityDocumentResource {
    /** Open and decode one document. This is the default when kind is omitted. */
    readonly kind?: 'document';
    /** Existing local document path or bytes. */
    readonly source: string | Uint8Array;
    /** Explicit format or filename hint, per-read Tag factories and Decoder limits. */
    readonly options?: OpenDocumentOptions;
    /** Enumerate the wire paths of a Tag document with an explicit traversal budget. */
    readonly tagPaths?: Pick<TagReadOptions, 'maxDepth' | 'maxNodes'>;
}

/** Metadata-only inspection of a folder or archive, with deferred region reads. */
export interface EntityBlueprintManifestResource {
    /** Scan metadata while deferring geometry. */
    readonly kind: 'blueprint-manifest';
    /** Local blueprint folder or archive path. */
    readonly source: string;
    /** Scan and stream budgets, source kind and local Tag factories. */
    readonly options?: BlueprintManifestOptions;
}

/** Full blueprint validation with an optional block ID translation between installations. */
export interface EntityBlueprintCheckResource {
    /** Load geometry and check references. */
    readonly kind: 'blueprint-check';
    /** Local blueprint path or archive bytes. */
    readonly source: string | Uint8Array;
    /** Parsing options. If omitted, normal Decoder format discovery applies. */
    readonly options?: OpenDocumentOptions<'sment' | 'blueprint-folder'>;
    /** Destination catalogue and diagnostic budget for the reference check. */
    readonly references?: Parameters<typeof validateBlueprintReferences>[1];
    /** Source and target namespaces for previewing block ID translations. */
    readonly remap?: { readonly source: BlockIdTable; readonly target: BlockIdTable };
}

/** Targeted inspection of one segment in a fixed region revision. */
export interface EntitySmd3SlotResource {
    /** Read one slot through the supplied range adapter. */
    readonly kind: 'smd3-slot';
    /** Fixed region revision supporting exact reads by byte offset. */
    readonly source: RandomAccessSource;
    /** Zero-based slot in the SMD3 region table. */
    readonly slot: number;
    /** Resource limits and optional cancellation signal. */
    readonly options?: Smd3StreamOptions;
}

/** Capture a complete Decoder 2.5 geometry revision and synchronize it with a receiver. */
export interface EntityGeometryResource {
    /** Select complete grid inspection. */
    readonly kind: 'geometry';
    /** Blueprint folder, archive or standalone region path. */
    readonly source: string;
    /** Source identifier including interpretation options. */
    readonly scope: string;
    /** Prior immutable revision, if still available. */
    readonly previous?: GeometryRevision;
    /** Receiver revision token; mismatches request a full update. */
    readonly receiverId?: string;
    /** Caller-owned worker pool, cache, cancellation and decoding limits. */
    readonly options?: GeometryOptions;
}

/** Resource selected independently of the SQL row. */
export type EntityResource = EntityDocumentResource | EntityBlueprintManifestResource |
    EntityBlueprintCheckResource | EntitySmd3SlotResource | EntityGeometryResource;

/** Blueprint document with explicit cross-resource and optional translation previews. */
export interface BlueprintCheck {
    /** Typed Decoder blueprint. */
    readonly document: OpenedDocument<'sment' | 'blueprint-folder'>;
    /** Header, geometry, controller and docking reference issues from Decoder. */
    readonly issues: readonly BlueprintReferenceIssue[];
    /** Name-based translation for occupied block IDs, if requested. */
    readonly remap?: readonly BlockIdResolution[];
}

/** Resource outcome with an exact result for the selected inspection mode. */
export type EntityResourceInspection =
    | { readonly ok: true; readonly kind: 'document'; readonly value: OpenedDocument; readonly tags?: readonly TagPathEntry[] }
    | { readonly ok: true; readonly kind: 'blueprint-manifest'; readonly value: BlueprintManifest }
    | { readonly ok: true; readonly kind: 'blueprint-check'; readonly value: BlueprintCheck }
    | { readonly ok: true; readonly kind: 'geometry'; readonly value: GeometryRevision; readonly update: GeometryUpdate }
    | { readonly ok: true; readonly kind: 'smd3-slot'; readonly value: Smd3StreamSegment | null }
    | { readonly ok: false; readonly diagnostic: SDKDecodeDiagnostic };

/** A minimal entity projection and optional inspection of a caller-selected resource. */
export interface EntityInspection {
    /** Entity row with its exact decimal ID and sector coordinates. */
    readonly entity: Pick<TableRows['ENTITIES'], typeof entityColumns[number]>;
    /** Document associated by the caller. Missing when no resource was supplied. */
    readonly resource?: EntityResourceInspection;
}

/** Decode one document and optionally enumerate the stable wire paths of its Tag tree. */
function inspectDocument(resource: EntityDocumentResource): EntityResourceInspection {
    const result = tryOpenDocument(resource.source, resource.options);
    if (!result.ok) return { ok: false, diagnostic: diagnosticLocation(result.diagnostic) };
    const value = result.value;
    if (resource.tagPaths === undefined) return { ok: true, kind: 'document', value };
    if (!(value.document instanceof TagDocument)) {
        throw new DecodeError('E_UNSUPPORTED', 'Tag paths require the tag document format', { format: value.format });
    }
    return { ok: true, kind: 'document', value, tags: [...walkTags(value.document.root, resource.tagPaths)] };
}

/** Load the complete blueprint for geometry-dependent checks and an optional remap preview. */
function checkBlueprint(resource: EntityBlueprintCheckResource): BlueprintCheck {
    const document = openDocument(resource.source, resource.options);
    if (document.format !== 'blueprint-folder' && document.format !== 'sment') {
        throw new DecodeError('E_UNSUPPORTED', 'Expected a blueprint document');
    }
    const issues = validateBlueprintReferences(document.document, resource.references);
    if (!resource.remap) return { document, issues };
    const ids = new Set(document.document.model().nodes().flatMap(node => [...node.blocks.countsByType().keys()]));
    return { document, issues, remap: planBlockIdRemap(ids, resource.remap.source, resource.remap.target) };
}

/** Inspect one explicitly chosen resource and report structured errors. Cancellation of range reads rejects. */
export async function inspectEntityResource(resource: EntityResource): Promise<EntityResourceInspection> {
    try {
        switch (resource.kind) {
            case 'blueprint-manifest':
                return { ok: true, kind: resource.kind, value: await inspectBlueprint(resource.source, resource.options) };
            case 'blueprint-check':
                return { ok: true, kind: resource.kind, value: checkBlueprint(resource) };
            case 'geometry': {
                const value = await captureGeometry(resource.scope, streamGeometry(resource.source, resource.options));
                const update = diffGeometry(resource.previous ?? null, value, resource.receiverId);
                return { ok: true, kind: resource.kind, value, update };
            }
            case 'smd3-slot':
                return { ok: true, kind: resource.kind, value: await readSmd3SegmentAt(resource.source, resource.slot, resource.options) };
            default: return inspectDocument(resource);
        }
    } catch (error) {
        if (resource.kind === 'smd3-slot' || resource.kind === 'geometry') resource.options?.signal?.throwIfAborted();
        return { ok: false, diagnostic: diagnosticLocation(decodeDiagnostic(error, {}, 'E_IO')) };
    }
}
