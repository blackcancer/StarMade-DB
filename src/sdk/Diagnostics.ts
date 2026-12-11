/** @fileoverview Structured binary errors safe to display in developer tools. */
import { decodeDiagnostic, type DecodeDiagnostic, type DecodeError } from 'starmade-decoder';

/** Decoder error code and location, with human-readable parser text omitted. */
export type SDKDecodeDiagnostic = Omit<DecodeDiagnostic, 'message'>;

/** Copy only the stable diagnostic fields from a decoder result. */
export function diagnosticLocation({ code, offset, path, format, version, field }: DecodeDiagnostic): SDKDecodeDiagnostic {
    return { code, offset, path, format, version, field };
}

/** Extract a Decoder exception's code and location, using the supplied field if necessary. */
export function decoderErrorLocation(error: DecodeError, field?: string): SDKDecodeDiagnostic {
    return diagnosticLocation(decodeDiagnostic(error, { field }));
}
