// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectAuthSecrets,
  hasDebugResponseContent,
  type DebugResponseCache,
} from '../../../src/features/playground/response-cache';
import { createDebugSessionKey } from '../../../src/features/playground/session-cache';
import {
  readPersistentDebugGeneration,
  readPersistentDebugResponse,
  writePersistentDebugResponse,
} from '../../../src/features/workspace/storage/operation-cache';
import {
  operationIdentity,
  scopeToken,
  identityKey,
} from '../../../src/features/workspace/storage/identity';
import {
  prepareOperation,
  flushPending,
  clearOperationDrafts,
  readOperationDraft,
  retainOperation,
} from '../../../src/features/workspace/storage/repository';
import { readWorkspaceRecord } from '../../../src/features/workspace/storage/database';
import type { DebugDraftRecord } from '../../../src/features/workspace/storage/records';

const appScope = (name: string) => ({ appId: `response-${name}`, serviceKey: 'single-app' });

const sessionKey = (scope: { appId: string; serviceKey: string }, method: string, path: string) =>
  createDebugSessionKey({ requestPrefix: scopeToken(scope), method, path });

const jsonResponse = (text: string, marker: string): DebugResponseCache => ({
  error: '',
  headers: [
    ['content-type', 'application/json'],
    ['x-trace-id', marker],
  ],
  json: { marker, text },
  limited: false,
  metrics: {
    contentType: 'application/json',
    duration: 12.5,
    requestBodySize: 2,
    requestHeaderSize: 128,
    responseBodySize: 32,
    responseHeaderSize: 64,
    status: 200,
    statusText: 'OK',
  },
  rawText: text,
  sentRequest: {
    body: '{"name":"Echo"}',
    contentType: 'application/json',
    cookies: [{ enabled: true, name: 'session', value: 'cookie-secret-value' }],
    headers: [
      ['Authorization', 'Bearer secret-token-value'],
      ['Content-Type', 'application/json'],
    ],
    method: 'post',
    sentAt: '12:00:00',
    url: 'https://example.test/api/items',
  },
  sseDropped: 0,
  sseEvents: [],
  text,
});

const emptyResponse = (): DebugResponseCache => ({
  error: '',
  headers: [],
  json: undefined,
  limited: false,
  rawText: '',
  sseDropped: 0,
  sseEvents: [],
  text: '',
});

const storedRecord = async (
  scope: { appId: string; serviceKey: string },
  method: string,
  path: string,
) =>
  readWorkspaceRecord<DebugDraftRecord>(
    'debugDrafts',
    identityKey(operationIdentity(scope, method, path)),
  );

afterEach(async () => {
  await flushPending();
});

describe('debug response persistence', () => {
  it('restores each interface response independently through the repository record', async () => {
    const scope = appScope('switch');
    const keyA = sessionKey(scope, 'get', '/alpha');
    const keyB = sessionKey(scope, 'get', '/beta');
    await prepareOperation(operationIdentity(scope, 'get', '/alpha'));
    await prepareOperation(operationIdentity(scope, 'get', '/beta'));

    writePersistentDebugResponse(keyA, jsonResponse('{"a":1}', 'alpha'));
    writePersistentDebugResponse(keyB, jsonResponse('{"b":2}', 'beta'));
    // Fixtures keep json consistent with rawText because rehydration reparses the stored text.
    await flushPending();

    expect(readPersistentDebugResponse(keyA)?.text).toBe('{"a":1}');
    expect(readPersistentDebugResponse(keyB)?.text).toBe('{"b":2}');
    const storedA = await storedRecord(scope, 'get', '/alpha');
    const storedB = await storedRecord(scope, 'get', '/beta');
    expect(storedA?.response?.rawText).toBe('{"a":1}');
    expect(storedB?.response?.rawText).toBe('{"b":2}');
  });

  it('replaces the previous response when the same interface sends a new request', async () => {
    const scope = appScope('refresh');
    const key = sessionKey(scope, 'post', '/items');
    await prepareOperation(operationIdentity(scope, 'post', '/items'));

    writePersistentDebugResponse(key, jsonResponse('{"marker":"first"}', 'first'));
    await flushPending();
    writePersistentDebugResponse(key, jsonResponse('{"marker":"second"}', 'second'));
    await flushPending();

    expect(readPersistentDebugResponse(key)?.json).toMatchObject({ marker: 'second' });
    const stored = await storedRecord(scope, 'post', '/items');
    expect(stored?.response?.rawText).toBe('{"marker":"second"}');
  });

  it('keeps the credential-bearing request snapshot out of memory and persistence', async () => {
    const scope = appScope('credentials');
    const key = sessionKey(scope, 'post', '/login');
    const identity = operationIdentity(scope, 'post', '/login');
    await prepareOperation(identity);

    writePersistentDebugResponse(key, jsonResponse('{"token":"x"}', 'login'));
    await flushPending();

    const stored = await storedRecord(scope, 'post', '/login');
    expect(stored?.response).toBeDefined();
    expect(stored?.response?.sentRequest).toBeUndefined();
    expect(JSON.stringify(stored?.response)).not.toContain('secret-token-value');
    expect(JSON.stringify(stored?.response)).not.toContain('cookie-secret-value');
    // Repository memory must follow the same rule: eviction is not the only credential protection.
    expect(readOperationDraft(identity)?.response?.sentRequest).toBeUndefined();
    expect(readPersistentDebugResponse(key)?.sentRequest).toBeUndefined();
  });

  it('redacts script-leaked Authorization and Cookie values in error and post results', async () => {
    const scope = appScope('redaction');
    const key = sessionKey(scope, 'post', '/redact');
    const identity = operationIdentity(scope, 'post', '/redact');
    await prepareOperation(identity);
    const leaked: DebugResponseCache = {
      ...emptyResponse(),
      error: '前置脚本失败: Authorization 为 Bearer secret-token-value',
      postResult: {
        status: 'error',
        issue: {
          stepName: '后置脚本',
          message: 'Cookie=session=cookie-secret-value 与 Bearer secret-token-value',
          actual: '响应体里的 Bearer secret-token-value 也应脱敏',
        },
        passedChecks: 2,
      },
      rawText: '服务端回显了 cookie-secret-value，普通短语不受影响',
      sentRequest: jsonResponse('', 'x').sentRequest,
      text: '服务端回显了 cookie-secret-value，普通短语不受影响',
    };

    writePersistentDebugResponse(key, leaked);
    await flushPending();

    const checkRedacted = (payload: unknown) => {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('secret-token-value');
      expect(serialized).not.toContain('cookie-secret-value');
      expect(serialized).toContain('***');
      expect(serialized).toContain('普通短语不受影响');
    };
    checkRedacted(readOperationDraft(identity)?.response);
    checkRedacted((await storedRecord(scope, 'post', '/redact'))?.response);

    const restored = readPersistentDebugResponse(key);
    // The error came from outside the pipelines, so exact redaction keeps it visible.
    expect(restored?.error).toBe('前置脚本失败: Authorization 为 ***');
    // Post-result issue fields are script-controlled text: they are withheld entirely whenever
    // credentials exist, while the structural outcome survives.
    expect(restored?.postResult?.issue).toBeUndefined();
    expect(restored?.postResult?.status).toBe('error');
    expect(restored?.postResult?.passedChecks).toBe(2);
    expect(restored?.rawText).toBe('服务端回显了 ***，普通短语不受影响');
  });

  it('redacts bare bearer tokens echoed without their scheme prefix', async () => {
    const scope = appScope('bare-bearer');
    const key = sessionKey(scope, 'get', '/echo');
    const identity = operationIdentity(scope, 'get', '/echo');
    await prepareOperation(identity);
    const echoed: DebugResponseCache = {
      ...emptyResponse(),
      headers: [
        ['content-type', 'text/plain'],
        ['x-echo-back', 'secret-token-value'],
      ],
      rawText: 'server echoed secret-token-value and prefix secret-token',
      sentRequest: jsonResponse('', 'x').sentRequest,
      text: 'server echoed secret-token-value and prefix secret-token',
    };

    writePersistentDebugResponse(key, echoed);
    await flushPending();

    const stored = (await storedRecord(scope, 'get', '/echo'))?.response;
    expect(JSON.stringify(stored)).not.toContain('secret-token-value');
    expect(stored?.rawText).toBe('server echoed *** and prefix secret-token');
    // Response headers echoing the bare token are redacted as well.
    expect(stored?.headers).toEqual([
      ['content-type', 'text/plain'],
      ['x-echo-back', '***'],
    ]);
    expect(readPersistentDebugResponse(key)?.rawText).toContain('***');
    expect(readOperationDraft(identity)?.response?.rawText).toContain('***');
  });

  it('collects query api keys and custom scheme headers from the final request', async () => {
    const scope = appScope('scheme-secrets');
    const key = sessionKey(scope, 'get', '/secure');
    await prepareOperation(operationIdentity(scope, 'get', '/secure'));
    const snapshot = jsonResponse('', 'x').sentRequest!;
    const echoed: DebugResponseCache = {
      ...emptyResponse(),
      error: '',
      rawText: '回显 query-secret-value 与 xcustom-secret-value',
      sentRequest: {
        ...snapshot,
        headers: [...snapshot.headers, ['X-Custom-Auth', 'xcustom-secret-value']],
        url: 'https://example.test/api/secure?api_key=query-secret-value',
      },
      text: '回显 query-secret-value 与 xcustom-secret-value',
    };

    writePersistentDebugResponse(key, {
      ...echoed,
      authSecrets: collectAuthSecrets({
        headers: [...echoed.sentRequest!.headers],
        queryParams: [['api_key', 'query-secret-value']],
        schemes: [
          { in: 'query', key: 'apiKeyAuth', name: 'api_key', type: 'apiKey' },
          { in: 'header', key: 'customAuth', name: 'X-Custom-Auth', type: 'apiKey' },
        ],
        securityValues: {},
      }),
    });
    await flushPending();

    const stored = (await storedRecord(scope, 'get', '/secure'))?.response;
    expect(stored?.rawText).toBe('回显 *** 与 ***');
    expect(JSON.stringify(stored)).not.toContain('query-secret-value');
    expect(JSON.stringify(stored)).not.toContain('xcustom-secret-value');
  });

  it('redacts url-encoded credential variants in echoed content', async () => {
    const scope = appScope('encoded');
    const key = sessionKey(scope, 'get', '/encoded');
    await prepareOperation(operationIdentity(scope, 'get', '/encoded'));
    const special = 'tok en/+=?end';
    const echoed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ securityValues: { bearer: special } }),
      rawText: `echo ${encodeURIComponent(special)} done`,
      text: `echo ${encodeURIComponent(special)} done`,
    };

    writePersistentDebugResponse(key, echoed);
    await flushPending();

    const stored = (await storedRecord(scope, 'get', '/encoded'))?.response;
    expect(JSON.stringify(stored)).not.toContain(encodeURIComponent(special));
    expect(JSON.stringify(stored)).not.toContain(special);
    expect(stored?.rawText).toBe('echo *** done');
  });

  it('withholds pre-request script errors entirely when credentials are in play', async () => {
    const scope = appScope('script-error');
    const key = sessionKey(scope, 'post', '/script');
    const identity = operationIdentity(scope, 'post', '/script');
    await prepareOperation(identity);
    // First-request failure: no sentRequest exists, only the input-side credential context.
    const failed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ securityValues: { bearer: 'secret-token-value' } }),
      error: '前置脚本失败: token secret-token-value 无效',
      errorFromScript: true,
    };

    writePersistentDebugResponse(key, failed);
    await flushPending();

    const stored = (await storedRecord(scope, 'post', '/script'))?.response;
    expect(JSON.stringify(stored)).not.toContain('secret-token-value');
    expect(stored?.error).toBe('');
    expect(readOperationDraft(identity)?.response?.error).toBe('');
    expect(readPersistentDebugResponse(key)?.error).toBe('');
  });

  it('keeps redacted network errors while still withholding script output details', async () => {
    const scope = appScope('network-error');
    const key = sessionKey(scope, 'post', '/network');
    await prepareOperation(operationIdentity(scope, 'post', '/network'));
    const failed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ securityValues: { bearer: 'secret-token-value' } }),
      error: 'connect ECONNREFUSED secret-token-value host',
      errorFromScript: false,
    };

    writePersistentDebugResponse(key, failed);
    await flushPending();

    const restored = readPersistentDebugResponse(key);
    expect(restored?.error).toBe('connect ECONNREFUSED *** host');
  });

  it('redacts credential literals inside object keys that reach persistence', async () => {
    const scope = appScope('object-keys');
    const key = sessionKey(scope, 'post', '/keys');
    await prepareOperation(operationIdentity(scope, 'post', '/keys'));
    const keyed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ securityValues: { bearer: 'secret-token-value' } }),
      json: { 'leak-secret-token-value': { nested: 'secret-token-value' } },
    };

    writePersistentDebugResponse(key, keyed);
    await flushPending();

    const stored = (await storedRecord(scope, 'post', '/keys'))?.response;
    const serialized = JSON.stringify(stored);
    expect(serialized).not.toContain('secret-token-value');
    expect(serialized).toContain('leak-***');
  });

  it('restores text and json numeric bodies with their original parse equivalence', async () => {
    const scope = appScope('equivalence');
    const textKey = sessionKey(scope, 'get', '/plain');
    const jsonKey = sessionKey(scope, 'get', '/number');
    await prepareOperation(operationIdentity(scope, 'get', '/plain'));
    await prepareOperation(operationIdentity(scope, 'get', '/number'));
    const plainText: DebugResponseCache = {
      ...emptyResponse(),
      metrics: { ...jsonResponse('', 'x').metrics!, contentType: 'text/plain' },
      rawText: '123',
      text: '123',
    };
    const jsonNumber: DebugResponseCache = {
      ...emptyResponse(),
      json: 123,
      metrics: jsonResponse('', 'x').metrics,
      rawText: '123',
      text: '123',
    };

    writePersistentDebugResponse(textKey, plainText);
    writePersistentDebugResponse(jsonKey, jsonNumber);
    await flushPending();

    const restoredText = readPersistentDebugResponse(textKey);
    expect(restoredText?.json).toBeUndefined();
    expect(restoredText?.jsonParsed).toBeFalsy();
    expect(restoredText?.rawText).toBe('123');
    const restoredJson = readPersistentDebugResponse(jsonKey);
    expect(restoredJson?.json).toBe(123);
    expect(restoredJson?.jsonParsed).toBe(true);
  });

  it('defers parsing large restored JSON instead of blocking synchronously', async () => {
    const scope = appScope('large-json');
    const key = sessionKey(scope, 'post', '/large');
    await prepareOperation(operationIdentity(scope, 'post', '/large'));
    const largeObject = {
      items: Array.from({ length: 4000 }, (_, index) => ({ index, pad: 'x'.repeat(300) })),
    };
    const rawText = JSON.stringify(largeObject);
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    const large: DebugResponseCache = {
      ...emptyResponse(),
      json: largeObject,
      metrics: {
        ...jsonResponse('', 'x').metrics!,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
      },
      rawText,
      text: rawText.slice(0, 100),
    };

    writePersistentDebugResponse(key, large);
    await flushPending();

    const restored = readPersistentDebugResponse(key);
    expect(restored?.jsonParsed).toBe(true);
    expect(restored?.json).toBeUndefined();
    expect(restored?.rawText).toBe(rawText);
  });

  it('redacts url-encoded bare bearer tokens echoed without their scheme prefix', async () => {
    const scope = appScope('bare-encoded');
    const key = sessionKey(scope, 'get', '/bare-encoded');
    await prepareOperation(operationIdentity(scope, 'get', '/bare-encoded'));
    const header = 'Basic abcd+/==';
    const bare = 'abcd+/==';
    const echoed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ headers: [['Authorization', header]] }),
      rawText: `echo ${encodeURIComponent(bare)} end`,
      text: `echo ${encodeURIComponent(bare)} end`,
    };

    writePersistentDebugResponse(key, echoed);
    await flushPending();

    const stored = (await storedRecord(scope, 'get', '/bare-encoded'))?.response;
    expect(JSON.stringify(stored)).not.toContain(encodeURIComponent(bare));
    expect(JSON.stringify(stored)).not.toContain(bare);
    expect(JSON.stringify(stored)).not.toContain(header);
    expect(stored?.rawText).toBe('echo *** end');
    expect(readPersistentDebugResponse(key)?.rawText).toBe('echo *** end');
  });

  it('redacts JSON-escaped credential forms in keys and values through persistence round-trip', async () => {
    const scope = appScope('json-escaped');
    const key = sessionKey(scope, 'post', '/json-escaped');
    await prepareOperation(operationIdentity(scope, 'post', '/json-escaped'));
    const secret = 'secret"value';
    const escaped = JSON.stringify(secret).slice(1, -1);
    const rawText = JSON.stringify({ [`key-${secret}`]: `value-${secret}` });
    const echoed: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: collectAuthSecrets({ securityValues: { bearer: secret } }),
      json: JSON.parse(rawText),
      rawText,
      text: rawText,
    };

    writePersistentDebugResponse(key, echoed);
    await flushPending();

    // The raw JSON on disk carries escape sequences, so plain literal matching cannot see them;
    // the escaped variant must be redacted in the stored text itself.
    const stored = (await storedRecord(scope, 'post', '/json-escaped'))?.response;
    const serialized = JSON.stringify(stored);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(escaped);
    expect(stored?.rawText).toContain('***');

    // Restoration reparses the redacted JSON text: keys and values stay credential-free.
    const restored = readPersistentDebugResponse(key);
    const restoredJson = JSON.stringify(restored?.json);
    expect(restoredJson).not.toContain(secret);
    expect(restoredJson).not.toContain(escaped);
    expect(restored?.json).toEqual({ 'key-***': 'value-***' });
  });

  it('withholds the entire snapshot when any credential is too short for reliable redaction', async () => {
    const scope = appScope('short-secret');
    const key = sessionKey(scope, 'post', '/short-secret');
    await prepareOperation(operationIdentity(scope, 'post', '/short-secret'));
    const shortAuth = collectAuthSecrets({ securityValues: { apiKey: 'abc' } });
    expect(shortAuth.hasShortCredentials).toBe(true);
    expect(shortAuth.redactable).toEqual([]);
    const scenarios: Array<{
      name: string;
      build: () => DebugResponseCache;
    }> = [
      {
        name: 'pre-request script error',
        build: () => ({
          ...emptyResponse(),
          authSecrets: shortAuth,
          error: '前置脚本失败: 令牌 abc 无效',
          errorFromScript: true,
        }),
      },
      {
        name: 'post-result issue',
        build: () => ({
          ...emptyResponse(),
          authSecrets: shortAuth,
          postResult: {
            issue: { message: '断言失败：期望 abc', stepName: '后置脚本' },
            passedChecks: 1,
            status: 'error',
          },
        }),
      },
      {
        name: 'response body echo',
        build: () => ({
          ...emptyResponse(),
          authSecrets: shortAuth,
          headers: [['x-echo', 'abc']],
          rawText: '服务端回显了 abc 请求令牌',
          text: '服务端回显了 abc 请求令牌',
        }),
      },
    ];
    for (const scenario of scenarios) {
      writePersistentDebugResponse(key, scenario.build());
      await flushPending();
      const stored = await storedRecord(scope, 'post', '/short-secret');
      expect(JSON.stringify(stored?.response), scenario.name).not.toContain('abc');
      expect(
        JSON.stringify(stored?.response ?? {}),
        `${scenario.name} must not persist any content`,
      ).not.toContain('服务端');
      expect(stored?.response?.error ?? '').toBe('');
      expect(stored?.response?.rawText ?? '').toBe('');
      expect(stored?.response?.postResult).toBeUndefined();
      expect(
        hasDebugResponseContent(readPersistentDebugResponse(key)),
        `${scenario.name} must restore nothing visible`,
      ).toBe(false);
    }
  });

  it('keeps exact redaction and script withholding when credentials are long enough', async () => {
    const scope = appScope('long-control');
    const key = sessionKey(scope, 'post', '/long-control');
    await prepareOperation(operationIdentity(scope, 'post', '/long-control'));
    const longAuth = collectAuthSecrets({ securityValues: { apiKey: 'abcd' } });
    expect(longAuth.hasShortCredentials).toBe(false);
    const persisted: DebugResponseCache = {
      ...emptyResponse(),
      authSecrets: longAuth,
      error: '前置脚本失败: 令牌 abcd 无效',
      errorFromScript: true,
      rawText: '回显 abcd 完成',
      text: '回显 abcd 完成',
    };

    writePersistentDebugResponse(key, persisted);
    await flushPending();

    const stored = (await storedRecord(scope, 'post', '/long-control'))?.response;
    expect(stored?.error).toBe('');
    expect(stored?.rawText).toBe('回显 *** 完成');
  });

  it('drops snapshots bound to a clear generation invalidated before the write', async () => {
    const scope = appScope('binding');
    const key = sessionKey(scope, 'get', '/bound');
    const identity = operationIdentity(scope, 'get', '/bound');
    await prepareOperation(identity);
    const birth = readPersistentDebugGeneration(key);

    writePersistentDebugResponse(key, jsonResponse('{"b":1}', 'bound'), birth);
    await flushPending();
    await clearOperationDrafts({ ...scope, method: 'get', path: '/bound' });
    await prepareOperation(identity);

    // A snapshot produced before the clear must never land, even though memory generations refresh.
    writePersistentDebugResponse(key, jsonResponse('{"b":2}', 'stale'), birth);
    await flushPending();
    expect((await storedRecord(scope, 'get', '/bound'))?.response).toBeUndefined();
    expect(readOperationDraft(identity)?.response).toBeUndefined();

    // Content produced after the clear binds to the refreshed generation and persists normally.
    const rebirth = readPersistentDebugGeneration(key);
    writePersistentDebugResponse(key, jsonResponse('{"b":3}', 'fresh'), rebirth);
    await flushPending();
    expect((await storedRecord(scope, 'get', '/bound'))?.response?.rawText).toBe('{"b":3}');
  });

  it('restores json and stream text from derivable fields instead of persisting duplicates', async () => {
    const scope = appScope('dedupe');
    const key = sessionKey(scope, 'get', '/stream');
    const identity = operationIdentity(scope, 'get', '/stream');
    await prepareOperation(identity);
    const rawEvent = 'event: message\ndata: {"deep":{"list":[true,null,3.5]}}\n\n';
    const snapshot: DebugResponseCache = {
      ...emptyResponse(),
      metrics: {
        contentType: 'text/event-stream',
        duration: 800,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: 512,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText: rawEvent,
      sseDropped: 2,
      sseEvents: [
        {
          data: '{"deep":{"list":[true,null,3.5]}}',
          event: 'message',
          id: 'evt-1',
          parsed: { deep: { list: [true, null, 3.5] } },
          sequence: 1,
          time: '2026-12-12T08:00:00.000Z',
        },
      ],
    };

    writePersistentDebugResponse(key, snapshot);
    await flushPending();

    const stored = (await storedRecord(scope, 'get', '/stream'))?.response;
    expect(stored?.rawText).toBe('');
    expect(stored?.sseEvents[0]?.parsed).toBeUndefined();
    expect(readOperationDraft(identity)?.response?.rawText).toBe('');

    const restored = readPersistentDebugResponse(key);
    expect(restored?.sseEvents).toEqual(snapshot.sseEvents);
    expect(restored?.rawText).toBe(`id: evt-1\n${rawEvent}`);
    expect(restored?.sseDropped).toBe(2);
    expect(restored?.metrics).toMatchObject({ status: 200, responseBodySize: 512 });
  });

  it('drops the parsed JSON object from storage and rehydrates it from rawText', async () => {
    const scope = appScope('json-dedupe');
    const key = sessionKey(scope, 'post', '/json');
    await prepareOperation(operationIdentity(scope, 'post', '/json'));

    writePersistentDebugResponse(key, jsonResponse('{"marker":"dup","n":1}', 'dup'));
    await flushPending();

    const stored = (await storedRecord(scope, 'post', '/json'))?.response;
    expect(stored?.rawText).toBe('{"marker":"dup","n":1}');
    expect(stored && 'json' in stored && stored.json !== undefined).toBe(false);

    const restored = readPersistentDebugResponse(key);
    expect(restored?.json).toEqual({ marker: 'dup', n: 1 });
  });

  it('cannot revive a response after another page cleared the operation draft', async () => {
    const scope = appScope('revival');
    const key = sessionKey(scope, 'get', '/cleared');
    const identity = operationIdentity(scope, 'get', '/cleared');
    await prepareOperation(identity);

    writePersistentDebugResponse(key, jsonResponse('{"c":1}', 'cleared'));
    await flushPending();
    expect(readPersistentDebugResponse(key)?.text).toBe('{"c":1}');

    await clearOperationDrafts({ ...scope, method: 'get', path: '/cleared' });
    await flushPending();
    expect(readOperationDraft(identity)).toBeUndefined();
    expect(readPersistentDebugResponse(key)).toBeUndefined();

    // Rehydrating after the clear must come back empty and stay empty across commits.
    await prepareOperation(identity);
    expect(readPersistentDebugResponse(key)).toBeUndefined();
    await flushPending();
    expect((await storedRecord(scope, 'get', '/cleared'))?.response).toBeUndefined();
  });

  it('evicts inactive response memory with the repository lifecycle and rehydrates on reopen', async () => {
    const scope = appScope('evict');
    const key = sessionKey(scope, 'get', '/evicted');
    const identity = operationIdentity(scope, 'get', '/evicted');
    const release = retainOperation(identity);
    await prepareOperation(identity);

    writePersistentDebugResponse(key, jsonResponse('{"e":1}', 'evicted'));
    await flushPending();
    expect(readOperationDraft(identity)?.response).toBeDefined();

    release();
    await flushPending();
    expect(readOperationDraft(identity)).toBeUndefined();
    const stored = await storedRecord(scope, 'get', '/evicted');
    expect(stored?.response?.rawText).toBe('{"e":1}');

    const reopen = retainOperation(identity);
    await prepareOperation(identity);
    expect(readPersistentDebugResponse(key)?.text).toBe('{"e":1}');
    reopen();
  });

  it('rejects queued response writes invalidated by a clear in another page', async () => {
    const scope = appScope('generation');
    const key = sessionKey(scope, 'get', '/guarded');
    const identity = operationIdentity(scope, 'get', '/guarded');
    await prepareOperation(identity);

    writePersistentDebugResponse(key, jsonResponse('{"g":1}', 'guarded'));
    await clearOperationDrafts({ ...scope, method: 'get', path: '/guarded' });
    await flushPending().catch(() => undefined);
    await flushPending().catch(() => undefined);

    expect((await storedRecord(scope, 'get', '/guarded'))?.response).toBeUndefined();
  });
});
