import { operationIdentity, parseScopeToken } from './identity';
import type { ClearGeneration } from './records';
import {
  patchOperationDraft,
  readOperationDraft,
  readOperationGeneration,
  clearOperationDrafts,
} from './repository';
import { sanitizeDebugDraft, type DebugDraft } from '../../playground/draft';
import {
  hasDebugResponseContent,
  rehydrateDebugResponse,
  toPersistableDebugResponse,
  type DebugResponseCache,
} from '../../playground/response-cache';
import type { DebugSessionCache } from '../../playground/session-cache';

/** Decodes the existing component key boundary into a typed persistent identity.
 * @param key Draft key carrying an application/service token instead of a request prefix.
 * @returns Operation identity and body media type.
 */
export const decodeDraftIdentity = (key: string) => {
  const [scope, method, path, media] = key
    .slice('nextdoc4j:workspace:draft:'.length)
    .split(':')
    .map(decodeURIComponent);
  return { identity: operationIdentity(parseScopeToken(scope), method, path), media };
};
/** Restores one body type with shared request parameters from a hydrated interface.
 * @param key Component draft key.
 * @param defaults Current document defaults for an unvisited media type.
 * @returns Sanitized request draft, or undefined for a first visit.
 */
export const readPersistentDebugDraft = (
  key: string,
  defaults?: DebugDraft,
): DebugDraft | undefined => {
  const { identity, media } = decodeDraftIdentity(key);
  const draft = readOperationDraft(identity);
  const body = draft?.bodies[media] ?? (draft?.common ? defaults : undefined);
  if (!body) return undefined;
  return sanitizeDebugDraft({
    ...body,
    headers: [],
    pathParams: [],
    queryParams: [],
    ...draft?.common,
  });
};
/** Saves one body branch and shared parameters without adding LocalStorage keys.
 * @param key Component draft key.
 * @param value Current request input after authentication filtering.
 * @returns Nothing; repository queues changed fields.
 */
export const writePersistentDebugDraft = (key: string, value: DebugDraft) => {
  const { identity, media } = decodeDraftIdentity(key);
  const { body, formFields, urlEncodedFields, ...common } = sanitizeDebugDraft(value);
  patchOperationDraft(identity, {
    common,
    bodies: { [media]: { body, formFields, urlEncodedFields } },
  });
};
/** Reads non-credential overrides belonging to an interface.
 * @param key Operation-wide component key.
 * @returns Previously sanitized overrides.
 */
export const readPersistentDebugSession = (key: string) =>
  readOperationDraft(decodeDraftIdentity(key).identity)?.session;
/** Saves sanitized non-credential overrides in the same interface record.
 * @param key Operation-wide component key.
 * @param session Override fields whose authentication values were already removed.
 * @returns Nothing; updates the persistent queue.
 */
export const writePersistentDebugSession = (key: string, session: DebugSessionCache) =>
  patchOperationDraft(decodeDraftIdentity(key).identity, { session });
/** Reads the latest response snapshot of an interface with derivable fields restored.
 * @param key Operation-wide component key.
 * @returns Cached response display state, or undefined before the first completed request.
 */
export const readPersistentDebugResponse = (key: string) => {
  const stored = readOperationDraft(decodeDraftIdentity(key).identity)?.response;
  return stored ? rehydrateDebugResponse(stored) : undefined;
};
/** Reports whether the repository holds a meaningful response for the pristine-write guard.
 * @param key Operation-wide component key.
 * @returns True only when a previous snapshot still carries displayable content.
 */
export const hasPersistentDebugResponse = (key: string) =>
  hasDebugResponseContent(readOperationDraft(decodeDraftIdentity(key).identity)?.response);
/** Reads the clear generation current panel content is bound to.
 * @param key Operation-wide component key.
 * @returns Hydrated generation snapshot, or undefined before the interface is prepared.
 */
export const readPersistentDebugGeneration = (key: string) =>
  readOperationGeneration(decodeDraftIdentity(key).identity);
/** Saves the latest response snapshot reduced to its durable, credential-free form.
 * @param key Operation-wide component key.
 * @param response Complete response display state; credentials and derivable fields are stripped.
 * @param generation Clear generation the snapshot was produced in; mismatched snapshots never write.
 * @returns Nothing; repository drops snapshots invalidated by an explicit clear and queues the rest.
 */
export const writePersistentDebugResponse = (
  key: string,
  response: DebugResponseCache,
  generation?: ClearGeneration,
) => {
  patchOperationDraft(
    decodeDraftIdentity(key).identity,
    {
      response: toPersistableDebugResponse(response),
    },
    { responseGeneration: generation },
  );
};
/** Removes the persisted response while keeping the interface's request draft intact.
 * @param key Operation-wide component key.
 * @returns Nothing; the response field is dropped from memory and queued storage.
 */
export const clearPersistentDebugResponse = (key: string) =>
  patchOperationDraft(decodeDraftIdentity(key).identity, { response: undefined });
/** Explicitly clears all body types and ordinary overrides for one interface.
 * @param key Operation-wide component key.
 * @returns Completion after the clear transaction commits.
 */
export const clearPersistentDebugOperation = (key: string) =>
  clearOperationDrafts(decodeDraftIdentity(key).identity);
