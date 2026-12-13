import type { PostResponseResult } from './pre-post-types';
import type { ResponseMetrics } from './response-metrics';
import { largeResponseBytes } from './response-preview';
import type { ResolvedSecurityScheme } from '../security/security';
import type { SseEvent, DebugParameter } from './types';

export interface RequestSnapshot {
  body: string;
  contentType: string;
  cookies: DebugParameter[];
  headers: Array<[string, string]>;
  method: string;
  sentAt: string;
  url: string;
}

export interface DebugResponseCache {
  /** Memory-only credential context of the producing attempt; stripped before persistence. */
  authSecrets?: AuthSecrets;
  error: string;
  /** Memory-only provenance of the error; script-produced errors never persist raw with credentials. */
  errorFromScript?: boolean;
  headers: Array<[string, string]>;
  json: unknown;
  /** Whether the original response parsed as JSON; restores text/plain numeric bodies unparsed. */
  jsonParsed?: boolean;
  limited: boolean;
  metrics?: ResponseMetrics;
  postResult?: PostResponseResult;
  rawText: string;
  sentRequest?: RequestSnapshot;
  sseDropped: number;
  sseEvents: SseEvent[];
  text: string;
}

/** Reports whether a response snapshot carries any visible result.
 * @param cache Complete or partial response snapshot.
 * @returns False for the untouched initial panel state.
 */
export const hasDebugResponseContent = (cache: DebugResponseCache | undefined) =>
  Boolean(
    cache &&
    (cache.error ||
      cache.text ||
      cache.rawText ||
      cache.metrics ||
      cache.sentRequest ||
      cache.postResult ||
      cache.sseEvents.length ||
      cache.headers.length),
  );

const credentialHeaderNames = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
]);
const redactedCredential = '***';
const minimumSecretLength = 4;
const schemePrefixPattern = /^(?:bearer|basic|digest|token|apikey)\s+/iu;

/** Credential context carried in memory: exact literals safe to replace plus the short-credential flag.
 *
 * Literal substring redaction is only reliable for secrets of at least four characters:
 * shorter fragments (like `abc`) appear in unrelated words, URLs and base64 data, so replacing
 * them blindly mangles innocent content while still missing partial echoes. Any non-empty
 * credential below that threshold therefore poisons the whole snapshot, which is withheld
 * entirely instead of being guessed at （宁不落盘）. The `hasShortCredentials` flag is computed
 * on the scheme-stripped bare form of every raw credential, because that is the shortest
 * surface an echo can carry.
 */
export interface AuthSecrets {
  /** Whether any non-empty credential is shorter than the reliable redaction threshold. */
  hasShortCredentials: boolean;
  /** Unique credential literals longest first; every entry is at least four characters. */
  redactable: string[];
}

/** Merges the credential contexts of the configured inputs and the final wire request.
 * @param contexts Credential contexts collected for the same attempt.
 * @returns Combined literals re-sorted longest first with the short-credential flag ORed.
 */
export const mergeAuthSecrets = (...contexts: AuthSecrets[]): AuthSecrets => ({
  hasShortCredentials: contexts.some((context) => context.hasShortCredentials),
  redactable: [...new Set(contexts.flatMap((context) => context.redactable))].sort(
    (left, right) => right.length - left.length,
  ),
});

/** Expands one credential into every literal form a response or script may quote verbatim.
 * @param secret Raw credential value.
 * @returns The value itself, the scheme-stripped bare token, their URL-encoded forms and
 * their JSON-escaped forms, so encoded echoes and raw JSON text are covered as well.
 */
const secretVariants = (secret: string): string[] => {
  const variants = new Set<string>();
  const candidates = [secret, secret.replace(schemePrefixPattern, '')];
  for (const candidate of candidates) {
    if (!candidate.trim()) continue;
    variants.add(candidate);
    variants.add(encodeURIComponent(candidate));
    // Raw JSON text carries the escaped form (JSON.stringify of the bare literal without the
    // surrounding quotes); encoding output needs no separate JSON treatment because
    // encodeURIComponent never produces characters JSON escapes.
    variants.add(JSON.stringify(candidate).slice(1, -1));
  }
  return [...variants];
};

/** Deduplicates, filters and orders credential literals for reliable replacement.
 * @param values Raw candidate secrets in arbitrary order.
 * @returns Unique secrets longest first so overlapping values redact the longest match.
 */
const normalizeSecrets = (values: string[]): string[] =>
  [...new Set(values.filter((value) => value.trim().length >= minimumSecretLength))].sort(
    (left, right) => right.length - left.length,
  );

/** Collects every credential the current authentication inputs can place on the wire.
 * @param input Entered security values, declared schemes plus the concrete headers, query parameters and cookies.
 * @returns Exact literals worth redacting everywhere plus the short-credential poisoning flag.
 */
export const collectAuthSecrets = (input: {
  cookies?: Array<Pick<DebugParameter, 'enabled' | 'value'>>;
  headers?: Array<readonly [string, string]>;
  queryParams?: Array<readonly [string, string]>;
  schemes?: Pick<ResolvedSecurityScheme, 'in' | 'key' | 'name' | 'type'>[];
  securityValues?: Record<string, string>;
}): AuthSecrets => {
  const raw: string[] = [];
  for (const value of Object.values(input.securityValues ?? {})) if (value) raw.push(value);
  for (const scheme of input.schemes ?? []) {
    if (scheme.type !== 'apiKey' || !scheme.in || scheme.in === 'cookie') continue;
    const name = (scheme.name || scheme.key).trim();
    if (!name) continue;
    if (scheme.in === 'header')
      for (const [headerName, value] of input.headers ?? [])
        if (headerName.toLowerCase() === name.toLowerCase()) raw.push(value);
    if (scheme.in === 'query')
      for (const [paramName, value] of input.queryParams ?? [])
        if (paramName === name) raw.push(value);
  }
  for (const [name, value] of input.headers ?? [])
    if (credentialHeaderNames.has(name.toLowerCase())) raw.push(value);
  for (const cookie of input.cookies ?? []) if (cookie.enabled !== false) raw.push(cookie.value);
  return {
    hasShortCredentials: raw.some(
      (value) => value.trim() && value.replace(schemePrefixPattern, '').trim().length < 4,
    ),
    redactable: normalizeSecrets(raw.flatMap(secretVariants)),
  };
};

/** Collects the credential values one concrete request carried.
 * @param snapshot Request snapshot about to leave memory-only storage.
 * @returns Exact literals worth redacting everywhere in the persisted copy plus the short flag.
 */
const snapshotSecrets = (snapshot: RequestSnapshot): AuthSecrets => {
  let queryParams: Array<readonly [string, string]> = [];
  try {
    queryParams = [...new URL(snapshot.url).searchParams.entries()];
  } catch {
    // A malformed snapshot URL simply contributes no query credentials.
  }
  return collectAuthSecrets({
    cookies: snapshot.cookies,
    headers: snapshot.headers,
    queryParams,
  });
};

/** Replaces credential literals inside free-form user content such as script errors.
 * @param value Text that may quote request credentials verbatim.
 * @param secrets Sorted credential values of the originating request.
 * @returns Text with every secret occurrence replaced by the redaction marker.
 */
const redactText = (value: string, secrets: string[]): string => {
  let result = value;
  for (const secret of secrets) result = result.split(secret).join(redactedCredential);
  return result;
};

/** Deep-copies display state while redacting credential literals in every string field.
 * @param value Response field that scripts or assertions may have filled with arbitrary text.
 * @param secrets Sorted credential values of the originating request.
 * @returns Redacted copy sharing no mutable structure with the original.
 */
const redactDeep = <T>(value: T, secrets: string[]): T => {
  if (!secrets.length) return value;
  if (typeof value === 'string') return redactText(value, secrets) as T;
  if (Array.isArray(value)) return value.map((entry) => redactDeep(entry, secrets)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        redactText(key, secrets),
        redactDeep(entry, secrets),
      ]),
    ) as T;
  return value;
};

/** Serializes one stream event exactly as the live SSE buffer does.
 * @param event Retained stream event.
 * @returns Wire-format text used by both the live panel and restored snapshots.
 */
const serializeSseEvent = (event: SseEvent) =>
  `${event.id ? `id: ${event.id}\n` : ''}event: ${event.event}\ndata: ${event.data}\n\n`;

/** Builds the stripped snapshot shape used when credentials make nothing safely persistable.
 * @param None; empty responses restore as untouched panels.
 * @returns Content-free snapshot that carries no displayable data of any kind.
 */
const emptyPersistableResponse = (): DebugResponseCache => ({
  error: '',
  headers: [],
  json: undefined,
  limited: false,
  rawText: '',
  sseDropped: 0,
  sseEvents: [],
  text: '',
});

/** Shrinks a display snapshot to the durable form stored in the operation draft record.
 * @param response Complete panel state, including the credential-bearing request snapshot.
 * @returns Persistable copy without sentRequest, derivable fields or credential literals.
 */
export const toPersistableDebugResponse = (response: DebugResponseCache): DebugResponseCache => {
  const context = mergeAuthSecrets(
    response.authSecrets ?? { hasShortCredentials: false, redactable: [] },
    ...(response.sentRequest ? [snapshotSecrets(response.sentRequest)] : []),
  );
  // Short credentials cannot be redacted by literal matching without mangling unrelated
  // text (they appear inside URLs, base64 data and ordinary words), while withholding only
  // exact hits would still leak echoes; the whole snapshot is withheld instead （宁不落盘）.
  if (context.hasShortCredentials) return emptyPersistableResponse();
  const secrets = context.redactable;
  // Scripts can quote arbitrarily truncated or transformed secrets, which literal matching cannot
  // cover; script-produced errors and post-result issue fields are withheld rather than guessed.
  // Any non-empty credential — long or short — triggers this boundary regardless of whether
  // the redaction length threshold filtered it out of exact replacement.
  const withholdScriptContent = secrets.length > 0;
  const redacted = redactDeep(
    {
      ...response,
      ...(response.errorFromScript && withholdScriptContent ? { error: '' } : {}),
      ...(withholdScriptContent && response.postResult
        ? { postResult: { ...response.postResult, issue: undefined } }
        : {}),
    },
    secrets,
  );
  const persisted: DebugResponseCache = {
    ...redacted,
    authSecrets: undefined,
    errorFromScript: undefined,
    jsonParsed: Boolean(response.jsonParsed || response.json !== undefined) || undefined,
    sentRequest: undefined,
  };
  if (persisted.rawText) persisted.json = undefined;
  if (persisted.sseEvents.length) {
    persisted.rawText = '';
    persisted.sseEvents = persisted.sseEvents.map((event) => ({ ...event, parsed: undefined }));
  }
  return persisted;
};

/** Rebuilds the full display snapshot from the durable form read out of the repository.
 * @param persisted Stored response without derivable fields.
 * @returns Complete panel state; large JSON stays unparsed for the caller's asynchronous parse.
 */
export const rehydrateDebugResponse = (persisted: DebugResponseCache): DebugResponseCache => {
  const restored: DebugResponseCache = { ...persisted };
  if (restored.sseEvents.length) {
    restored.sseEvents = restored.sseEvents.map((event) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        // Event data can be any text payload.
      }
      return { ...event, parsed };
    });
    if (!restored.rawText) restored.rawText = restored.sseEvents.map(serializeSseEvent).join('');
  }
  if (restored.jsonParsed && restored.json === undefined && restored.rawText) {
    const byteLength =
      restored.metrics?.responseBodySize ?? new TextEncoder().encode(restored.rawText).byteLength;
    if (byteLength <= largeResponseBytes)
      try {
        restored.json = JSON.parse(restored.rawText);
      } catch {
        // A damaged record simply stays unparsed.
      }
    // Larger responses restore with json undefined; the panel parses them asynchronously instead
    // of blocking the main thread with a synchronous multi-megabyte JSON.parse.
  }
  return restored;
};
