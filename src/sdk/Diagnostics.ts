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

/** Only known literal codes may cross the sharing boundary. */
const shareable = new Set(['E_FORMAT','E_TRUNCATED','E_RANGE','E_LIMIT','E_UNSUPPORTED','E_INCOMPLETE','E_IO','E_CONFLICT',
    'SQL_EXECUTION_FAILED','QUERY_TIMEOUT','CONNECTION_FAILED','VALIDATION_ERROR','CONFIGURATION_ERROR']);

/** Omit SQL, arguments, free text, paths and nested causes from a shareable error. */
export function shareDiagnostic(input:unknown) {
    const {code,offset}=Object(input);
    return {code:shareable.has(code)?String(code):'UNKNOWN',
        ...Number.isSafeInteger(offset)&&offset>=0?{offset:Number(offset)}:{}};
}

/** Build and optionally log the same allowlisted report, without serializing source objects. */
export function shareReport(errors:readonly unknown[],log?:(message:string)=>void){
    const diagnostics=errors.map(shareDiagnostic);
    log?.(JSON.stringify(diagnostics));
    return diagnostics;
}
