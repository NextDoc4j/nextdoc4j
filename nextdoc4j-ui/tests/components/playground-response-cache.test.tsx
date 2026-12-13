// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  usePlaygroundRequest,
  type PlaygroundRequestControls,
} from '../../src/features/playground/use-playground-request';
import { hasDebugResponseContent } from '../../src/features/playground/response-cache';
import { executePreRequestPipeline } from '../../src/features/playground/pre-post-engine';
import { processResponseJson } from '../../src/features/playground/response-processing';
import {
  createWorkflowStep,
  type PrePostPhaseConfig,
} from '../../src/features/playground/pre-post-types';
import * as operationCache from '../../src/features/workspace/storage/operation-cache';
import { createDebugSessionKey } from '../../src/features/playground/session-cache';
import {
  operationIdentity,
  scopeToken,
  identityKey,
} from '../../src/features/workspace/storage/identity';
import {
  clearOperationDrafts,
  flushPending,
  prepareOperation,
  retainOperation,
} from '../../src/features/workspace/storage/repository';
import { readWorkspaceRecord } from '../../src/features/workspace/storage/database';
import { holdWorkspaceWrites } from '../fixtures/workspace-write-hold';
import type { DebugDraftRecord } from '../../src/features/workspace/storage/records';
import type { ApiOperation, OpenApiDocument } from '../../src/types/openapi';

vi.mock('../../src/features/workspace/storage/operation-cache', async () => {
  const actual = await vi.importActual<typeof operationCache>(
    '../../src/features/workspace/storage/operation-cache',
  );
  return {
    ...actual,
    writePersistentDebugResponse: vi.fn(actual.writePersistentDebugResponse),
  };
});

vi.mock('../../src/features/playground/pre-post-engine', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/features/playground/pre-post-engine')
  >('../../src/features/playground/pre-post-engine');
  return {
    ...actual,
    executePreRequestPipeline: vi.fn(),
  };
});

vi.mock('../../src/features/playground/response-processing', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/features/playground/response-processing')
  >('../../src/features/playground/response-processing');
  return {
    ...actual,
    processResponseJson: vi.fn(actual.processResponseJson),
  };
});

const writeSpy = vi.mocked(operationCache.writePersistentDebugResponse);
const prePipelineMock = vi.mocked(executePreRequestPipeline);
const processJsonMock = vi.mocked(processResponseJson);

let scope = { appId: 'hook-response-cache', serviceKey: 'single-app' };
let storageScope = scopeToken(scope);

const operationA: ApiOperation = { group: 'users', method: 'get', path: '/alpha', responses: {} };
const operationB: ApiOperation = { group: 'users', method: 'get', path: '/beta', responses: {} };
const openApiDocument: OpenApiDocument = {
  paths: { '/alpha': { get: operationA }, '/beta': { get: operationB } },
};

const sessionKeyFor = (operation: ApiOperation) =>
  createDebugSessionKey({
    requestPrefix: storageScope,
    method: operation.method,
    path: operation.path,
  });

let host: HTMLDivElement;
let root: Root;
let controls: PlaygroundRequestControls;

const responsePayloads = new Map<string, unknown>();

const fetchMock = vi.fn((url: string | URL) => {
  const payload = responsePayloads.get(new URL(String(url)).pathname) ?? { unexpected: true };
  return Promise.resolve(
    new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
});

/** Renders one operation's request hook exactly as the workspace remounts it per interface. */
function Harness({
  operation,
  cacheEnabled = true,
  preRequestConfig = { steps: [] },
}: {
  operation: ApiOperation;
  cacheEnabled?: boolean;
  preRequestConfig?: PrePostPhaseConfig;
}) {
  controls = usePlaygroundRequest({
    request: {
      body: undefined,
      bodyKind: 'json',
      bodyPreview: '{}',
      cookies: [],
      formFields: [],
      formFiles: [],
      headers: new Headers({ 'content-type': 'application/json' }),
      method: operation.method.toUpperCase(),
      url: new URL(`https://example.test/api${operation.path}`),
      urlEncodedFields: [],
    },
    sendBrowserCredentials: false,
    setFeedback: vi.fn(),
    contentType: 'application/json',
    workflowScope: storageScope,
    sessionKey: sessionKeyFor(operation),
    debugCacheEnabled: cacheEnabled,
    setFlowData: vi.fn(),
    preRequestConfig,
    timeoutSeconds: 30,
    requestTab: 'body',
    body: '{}',
    bodyKind: 'json',
    pathParams: [],
    formFields: [],
    urlEncodedFields: [],
    effectiveQuery: [],
    requestPrefix: '',
    securityValues: {},
    securitySchemes: [],
    document: openApiDocument,
    binaryFile: undefined,
    formFiles: [],
    formFileEnabled: {},
    onSecurityValuesChange: vi.fn(),
    appendLog: vi.fn(),
    flushLogs: vi.fn(),
    pathOverride: undefined,
    requestBaseUrl: 'https://example.test/api',
    setResponseTab: vi.fn(),
    operation,
    excludedParameters: [],
    postResponseConfig: { steps: [] },
    settingsOpen: false,
  });
  return (
    <div>
      <button data-testid="send" onClick={() => void controls.send()} type="button">
        发送
      </button>
      <pre data-testid="response">{controls.responseText}</pre>
      <div data-testid="error">{controls.responseError}</div>
      <div data-testid="http">{controls.responseMetrics?.status ?? ''}</div>
      <div data-testid="headers">{String(controls.responseHeaders.length)}</div>
      <div data-testid="sse-count">{String(controls.sseEvents.length)}</div>
      <div data-testid="json">{controls.responseJson === undefined ? 'none' : 'ready'}</div>
      <div data-testid="streaming">{String(controls.streaming)}</div>
    </div>
  );
}

const text = (testId: string) => host.querySelector(`[data-testid="${testId}"]`)!.textContent;
const clickSend = () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')!.click();

const renderOperation = async (
  operation: ApiOperation,
  key: string,
  cacheEnabled = true,
  preRequestConfig?: PrePostPhaseConfig,
) => {
  await act(async () =>
    root.render(
      <Harness
        key={key}
        operation={operation}
        cacheEnabled={cacheEnabled}
        preRequestConfig={preRequestConfig}
      />,
    ),
  );
};

const sendAndSettle = async () => {
  await act(async () => clickSend());
  await vi.waitFor(() => expect(text('http')).toBe('200'));
};

const storedResponse = async (operation: ApiOperation) =>
  (
    await readWorkspaceRecord<DebugDraftRecord>(
      'debugDrafts',
      identityKey(operationIdentity(scope, operation.method, operation.path)),
    )
  )?.response;

beforeEach(async (context) => {
  const slug = context.task.name
    .replace(/[^a-z0-9]+/gi, '-')
    .toLowerCase()
    .slice(0, 48);
  scope = { appId: `hook-${slug}`, serviceKey: 'single-app' };
  storageScope = scopeToken(scope);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  responsePayloads.clear();
  fetchMock.mockClear();
  writeSpy.mockClear();
  await prepareOperation(operationIdentity(scope, 'get', '/alpha'));
  await prepareOperation(operationIdentity(scope, 'get', '/beta'));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  await flushPending().catch(() => undefined);
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('playground response cache across interface switches', () => {
  it('restores each interface response after switching away and back', async () => {
    responsePayloads.set('/alpha', { marker: 'alpha-v1' });
    responsePayloads.set('/beta', { marker: 'beta-v1' });

    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    expect(text('response')).toContain('alpha-v1');
    expect(Number(text('headers'))).toBeGreaterThan(0);

    await renderOperation(operationB, 'beta');
    expect(text('response')).toBe('');
    await sendAndSettle();
    expect(text('response')).toContain('beta-v1');

    await renderOperation(operationA, 'alpha');
    expect(text('response')).toContain('alpha-v1');
    expect(text('http')).toBe('200');
    expect(Number(text('headers'))).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await renderOperation(operationB, 'beta');
    expect(text('response')).toContain('beta-v1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('replaces the cached response when the interface sends again', async () => {
    responsePayloads.set('/alpha', { marker: 'alpha-v1' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    expect(text('response')).toContain('alpha-v1');

    responsePayloads.set('/alpha', { marker: 'alpha-v2' });
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('response')).toContain('alpha-v2'));

    expect(operationCache.readPersistentDebugResponse(sessionKeyFor(operationA))?.text).toContain(
      'alpha-v2',
    );
    expect(
      operationCache.readPersistentDebugResponse(sessionKeyFor(operationA))?.text,
    ).not.toContain('alpha-v1');
  });

  it('restores the cached error after a failed request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('error')).toBe('Failed to fetch'));

    await renderOperation(operationB, 'beta');
    expect(text('error')).toBe('');

    await renderOperation(operationA, 'alpha');
    expect(text('error')).toBe('Failed to fetch');
  });

  it('restores from the persistent record after inactive memory was evicted', async () => {
    responsePayloads.set('/alpha', { marker: 'alpha-persisted' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    await renderOperation(operationB, 'beta');

    // Simulate the workspace releasing the inactive operation before reopening it.
    const identity = operationIdentity(scope, 'get', '/alpha');
    const release = retainOperation(identity);
    release();
    await flushPending();

    // The app always rehydrates an operation before mounting its playground.
    await prepareOperation(identity);
    await renderOperation(operationA, 'alpha');
    expect(text('response')).toContain('alpha-persisted');
    expect(text('http')).toBe('200');
  });

  it('clears the panel and cache through resetResponse', async () => {
    responsePayloads.set('/alpha', { marker: 'alpha-v1' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(true);

    await act(async () => controls.resetResponse());
    expect(text('response')).toBe('');
    expect(text('http')).toBe('');
    await flushPending();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);

    await renderOperation(operationB, 'beta');
    await renderOperation(operationA, 'alpha');
    expect(text('response')).toBe('');
    expect(text('http')).toBe('');
    await flushPending();
    expect(operationCache.readPersistentDebugResponse(sessionKeyFor(operationA))).toBeUndefined();
    const stored = await readWorkspaceRecord<DebugDraftRecord>(
      'debugDrafts',
      identityKey(operationIdentity(scope, 'get', '/alpha')),
    );
    expect(stored && 'response' in stored).toBe(false);
    expect(stored?.bodies).toBeDefined();
  });

  it('aborting through resetResponse prevents an in-flight request from repopulating results', async () => {
    // The project target predates Promise.withResolvers, so the resolver is captured manually.
    let resolveHanging: (response: Response) => void = () => undefined;
    const hanging = new Promise<Response>((resolve) => {
      resolveHanging = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => hanging),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());

    await act(async () => controls.resetResponse());
    expect(text('response')).toBe('');
    await flushPending();
    writeSpy.mockClear();

    resolveHanging(
      new Response(JSON.stringify({ marker: 'stale' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(text('response')).toBe('');
    expect(text('http')).toBe('');
    expect(writeSpy).not.toHaveBeenCalled();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);
  });

  it('aborting through resetResponse prevents an in-flight SSE stream from writing cache', async () => {
    // Stream publishes use a 100 ms batching timer; waiting past it inside act keeps every
    // state update wrapped instead of leaking React act warnings into the test output.
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
        ),
      ),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('streaming')).toBe('true'));

    const encoder = new TextEncoder();
    await act(async () => {
      streamController?.enqueue(encoder.encode('data: {"n":1}\n\n'));
      // The 100 ms publish timer must fire inside act or its state updates leak act warnings.
      await new Promise((resolve) => setTimeout(resolve, 130));
    });
    await vi.waitFor(() => expect(text('sse-count')).toBe('1'));

    await act(async () => controls.resetResponse());
    await flushPending();
    expect(text('sse-count')).toBe('0');
    writeSpy.mockClear();

    await act(async () => {
      streamController?.enqueue(encoder.encode('data: {"n":2}\n\n'));
      streamController?.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(text('sse-count')).toBe('0');
    expect(writeSpy).not.toHaveBeenCalled();
    await flushPending();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);
  });

  it('throttles persistence during streaming and writes the complete final stream once', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
        ),
      ),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('streaming')).toBe('true'));
    writeSpy.mockClear();

    const encoder = new TextEncoder();
    for (let index = 1; index <= 6; index += 1) {
      await act(async () => {
        streamController?.enqueue(encoder.encode(`data: {"n":${index}}\n\n`));
        // 120 ms spacing exceeds the 100 ms publish batching window on purpose.
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    }
    await vi.waitFor(() => expect(text('sse-count')).toBe('6'));
    expect(text('streaming')).toBe('true');
    const duringStreamCalls = writeSpy.mock.calls.length;

    await act(async () => {
      streamController?.close();
    });
    await vi.waitFor(() => expect(text('streaming')).toBe('false'));
    await flushPending();

    // Multiple published batches must not produce one persistence write per batch.
    expect(duringStreamCalls).toBeLessThanOrEqual(2);
    expect(writeSpy.mock.calls.length - duringStreamCalls).toBeLessThanOrEqual(2);

    const restored = operationCache.readPersistentDebugResponse(sessionKeyFor(operationA));
    expect(restored?.sseEvents.length).toBe(6);
    expect(restored?.rawText).toContain('"n":6');
    const stored = await storedResponse(operationA);
    expect(stored?.sseEvents.length).toBe(6);
    expect(stored?.rawText).toBe('');
  });

  it('persists the final partial stream once when the user switches away mid-stream', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
        ),
      ),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('streaming')).toBe('true'));

    const encoder = new TextEncoder();
    await act(async () => {
      streamController?.enqueue(encoder.encode('data: {"n":1}\n\n'));
      // The 100 ms publish timer must fire inside act or its state updates leak act warnings.
      await new Promise((resolve) => setTimeout(resolve, 130));
    });
    await vi.waitFor(() => expect(text('sse-count')).toBe('1'));

    await renderOperation(operationB, 'beta');
    await flushPending();
    const stored = await storedResponse(operationA);
    expect(stored?.sseEvents.length).toBe(1);

    await renderOperation(operationA, 'alpha');
    expect(text('sse-count')).toBe('1');
  });

  it('restores the persisted response when enabling the cache on an untouched panel', async () => {
    responsePayloads.set('/alpha', { marker: 'toggle-restore' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    expect(writeSpy).toHaveBeenCalled();

    // Reload the page with the cache disabled: the panel starts empty.
    await renderOperation(operationA, 'alpha-off', false);
    expect(text('response')).toBe('');

    // Enabling the cache in place must restore instead of overwriting the record with emptiness.
    writeSpy.mockClear();
    await renderOperation(operationA, 'alpha-off', true);
    expect(text('response')).toContain('toggle-restore');
    expect(text('http')).toBe('200');
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('toggle-restore');
  });

  it('keeps the newer response produced while the cache was disabled', async () => {
    responsePayloads.set('/alpha', { marker: 'old-persisted' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    await renderOperation(operationA, 'alpha-off', false);
    expect(text('response')).toBe('');

    responsePayloads.set('/alpha', { marker: 'fresh-disabled' });
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('response')).toContain('fresh-disabled'));

    await renderOperation(operationA, 'alpha-off', true);
    expect(text('response')).toContain('fresh-disabled');
    expect(text('response')).not.toContain('old-persisted');

    // Enabling the cache again starts persisting the newer response.
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('fresh-disabled');
  });

  it('persists nothing while the cache is disabled', async () => {
    responsePayloads.set('/alpha', { marker: 'never-persisted' });
    await renderOperation(operationA, 'alpha', false);
    await sendAndSettle();
    await flushPending();
    expect(writeSpy).not.toHaveBeenCalled();
    expect(await storedResponse(operationA)).toBeUndefined();

    await renderOperation(operationB, 'beta', false);
    await renderOperation(operationA, 'alpha', false);
    expect(text('response')).toBe('');
  });

  it('does not resurrect the response after another page cleared the operation', async () => {
    responsePayloads.set('/alpha', { marker: 'cleared-elsewhere' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    await renderOperation(operationB, 'beta');

    // Another page clears this operation's drafts before the user returns to it.
    await clearOperationDrafts({ ...scope, method: 'get', path: '/alpha' });
    await flushPending();
    const identity = operationIdentity(scope, 'get', '/alpha');
    const release = retainOperation(identity);
    release();
    await flushPending().catch(() => undefined);
    await prepareOperation(identity);
    writeSpy.mockClear();

    await renderOperation(operationA, 'alpha');
    expect(text('response')).toBe('');
    await flushPending().catch(() => undefined);
    const alphaWrites = writeSpy.mock.calls.filter(([key]) => key.includes('%2Falpha'));
    expect(alphaWrites).toEqual([]);
    expect(await storedResponse(operationA)).toBeUndefined();
  });

  it('rejects the unmount snapshot write once the operation was cleared before the panel reset', async () => {
    responsePayloads.set('/alpha', { marker: 'pre-clear' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('pre-clear');

    // The explicit clear commits while the panel is still mounted with its pre-clear snapshot.
    await clearOperationDrafts({ ...scope, method: 'get', path: '/alpha' });
    await flushPending();

    // Switching away inside the notification window unmounts the panel before any reset effect;
    // the bound generation of its stale snapshot no longer matches and the write must be dropped.
    await renderOperation(operationB, 'beta');
    await flushPending();
    const stored = await readWorkspaceRecord<DebugDraftRecord>(
      'debugDrafts',
      identityKey(operationIdentity(scope, 'get', '/alpha')),
    );
    expect(stored?.response).toBeUndefined();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);
  });

  it('invalidates a restored response when a new send stalls inside pre-processing', async () => {
    responsePayloads.set('/alpha', { marker: 'restored-then-sent' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();

    // Reopening restores the persisted response in place.
    await renderOperation(operationB, 'beta');
    await renderOperation(operationA, 'alpha');
    expect(text('response')).toContain('restored-then-sent');

    // The new send stalls inside the pre-request pipeline before producing anything.
    const enabledPreSteps: PrePostPhaseConfig = {
      steps: [createWorkflowStep('script', 'pre-request')],
    };
    prePipelineMock.mockImplementationOnce(() => new Promise<never>(() => undefined));
    await renderOperation(operationA, 'alpha', true, enabledPreSteps);
    await act(async () => clickSend());
    await vi.waitFor(() => expect(prePipelineMock).toHaveBeenCalledTimes(1));
    expect(text('response')).toBe('');

    // Switching away and back must not revive the response the new send already invalidated.
    await renderOperation(operationB, 'beta');
    await renderOperation(operationA, 'alpha');
    expect(text('response')).toBe('');
    expect(text('http')).toBe('');
    await flushPending();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);
  });

  it('persists the latest stream batch when switching away before the publish timer fires', async () => {
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamController = controller;
              },
            }),
            { status: 200, headers: { 'content-type': 'text/event-stream' } },
          ),
        ),
      ),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('streaming')).toBe('true'));

    const encoder = new TextEncoder();
    await act(async () => {
      streamController?.enqueue(encoder.encode('data: {"n":1}\n\n'));
      // The 100 ms publish timer must fire inside act or its state updates leak act warnings.
      await new Promise((resolve) => setTimeout(resolve, 130));
    });
    await vi.waitFor(() => expect(text('sse-count')).toBe('1'));

    // The second batch arrives inside the 100 ms publish window and never reaches React state.
    await act(async () => {
      streamController?.enqueue(encoder.encode('data: {"n":2}\n\n'));
    });
    expect(text('sse-count')).toBe('1');

    await renderOperation(operationB, 'beta');
    await flushPending();
    const stored = await storedResponse(operationA);
    expect(stored?.sseEvents.length).toBe(2);
    expect(stored?.sseEvents[1]?.data).toBe('{"n":2}');

    await renderOperation(operationA, 'alpha');
    expect(text('sse-count')).toBe('2');
  });

  it('restores large JSON without blocking and fills the parsed view asynchronously', async () => {
    const key = sessionKeyFor(operationA);
    const largeObject = {
      items: Array.from({ length: 3000 }, (_, index) => ({ index, pad: 'x'.repeat(400) })),
    };
    const rawText = JSON.stringify(largeObject);
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: largeObject,
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText,
      sseDropped: 0,
      sseEvents: [],
      text: rawText.slice(0, 100),
    });
    await flushPending();

    await renderOperation(operationA, 'alpha');
    // The multi-megabyte body is not parsed synchronously during mount restoration.
    expect(operationCache.readPersistentDebugResponse(key)?.json).toBeUndefined();
    // The panel fills the JSON view asynchronously instead.
    await vi.waitFor(() => expect(text('json')).toBe('ready'));
    expect(text('http')).toBe('200');
  });

  it('restarts the asynchronous parse when switching away before a large JSON finishes', async () => {
    const key = sessionKeyFor(operationA);
    const largeObject = {
      items: Array.from({ length: 3000 }, (_, index) => ({ index, pad: 'x'.repeat(400) })),
    };
    const rawText = JSON.stringify(largeObject);
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: largeObject,
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText,
      sseDropped: 0,
      sseEvents: [],
      text: rawText.slice(0, 100),
    });
    await flushPending();

    // The first mount starts the worker parse, but the user leaves before it ever returns.
    processJsonMock.mockImplementationOnce(() => new Promise<never>(() => undefined));
    await renderOperation(operationA, 'alpha');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(1);
    expect(text('json')).toBe('none');

    // Mirror and unmount writes must not erase the jsonParsed marker while parsing is pending.
    await renderOperation(operationB, 'beta');
    await flushPending();
    expect((await storedResponse(operationA))?.jsonParsed).toBe(true);

    // Remounting sees the marker and starts a fresh parse that restores the JSON view.
    await renderOperation(operationA, 'alpha');
    await vi.waitFor(() => expect(text('json')).toBe('ready'));
    expect(processJsonMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(text('http')).toBe('200');
  });

  it('drops the jsonParsed marker after the restore parse fails so reopening never re-parses', async () => {
    const key = sessionKeyFor(operationA);
    // Over one megabyte of damaged JSON forces the asynchronous restore parse that rejects.
    const rawText = `{"broken":${'x'.repeat(1024 * 1024)}`;
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: { damaged: true },
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText,
      sseDropped: 0,
      sseEvents: [],
      text: rawText.slice(0, 100),
    });
    await flushPending();

    await renderOperation(operationA, 'alpha');
    // The worker fallback rejects on the damaged payload; let the failure callback settle.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(1);
    expect(text('json')).toBe('none');

    // The failed parse drops the marker from the mirror cache and the persisted record at
    // once, so the unmount write cannot revive it when the user switches away.
    await renderOperation(operationB, 'beta');
    await flushPending();
    expect((await storedResponse(operationA))?.jsonParsed).toBeFalsy();

    // Reopening keeps the text display without ever restarting the failing parse.
    await renderOperation(operationA, 'alpha');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(1);
    expect(text('json')).toBe('none');
    expect(text('response')).toContain('broken');
  });

  it('never writes the old snapshot back when sending and switching away in one batch', async () => {
    responsePayloads.set('/alpha', { marker: 'stale-response' });
    await renderOperation(operationA, 'alpha');
    await sendAndSettle();
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('stale-response');

    // send() invalidates the persisted response synchronously; switching away in the same
    // update batch must not let the unmount flush revive the snapshot it just invalidated.
    await act(async () => {
      void controls.send();
      root.render(
        <Harness key="beta" operation={operationB} cacheEnabled preRequestConfig={{ steps: [] }} />,
      );
    });
    await flushPending();

    expect(await storedResponse(operationA)).toBeUndefined();
    expect(
      hasDebugResponseContent(
        operationCache.readPersistentDebugResponse(sessionKeyFor(operationA)),
      ),
    ).toBe(false);
  });

  it('never lets the unmounted panel restore parse failure overwrite a newer response', async () => {
    const key = sessionKeyFor(operationA);
    // Over one megabyte of damaged JSON forces the asynchronous restore parse path.
    const damagedRaw = `{"broken":${'x'.repeat(1024 * 1024)}`;
    expect(new TextEncoder().encode(damagedRaw).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: { damaged: true },
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(damagedRaw).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText: damagedRaw,
      sseDropped: 0,
      sseEvents: [],
      text: damagedRaw.slice(0, 100),
    });
    await flushPending();

    // The first panel mounts with its restore parse hanging, then unmounts before it settles.
    let rejectStaleParse: (error: Error) => void = () => undefined;
    processJsonMock.mockImplementationOnce(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectStaleParse = reject;
        }),
    );
    await renderOperation(operationA, 'alpha');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(1);
    expect(text('json')).toBe('none');
    await renderOperation(operationB, 'beta');
    await flushPending();

    // Reopening the same interface restores the still-marked record and stalls its re-parse.
    processJsonMock.mockImplementationOnce(() => new Promise<never>(() => undefined));
    await renderOperation(operationA, 'alpha');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(2);

    // The reopened panel sends a new request whose response is persisted.
    responsePayloads.set('/alpha', { marker: 'fresh-alpha' });
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('response')).toContain('fresh-alpha'));
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('fresh-alpha');

    // The unmounted panel's parse failure arrives late: neither memory nor storage may lose
    // the newer response to its corrupted stale snapshot.
    rejectStaleParse(new SyntaxError('Unexpected end of JSON input'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(operationCache.readPersistentDebugResponse(key)?.rawText).toContain('fresh-alpha');
    expect(operationCache.readPersistentDebugResponse(key)?.rawText).not.toContain('broken');
    await flushPending();
    expect((await storedResponse(operationA))?.rawText).toContain('fresh-alpha');
    expect(text('response')).toContain('fresh-alpha');
  });

  it('creates the jsonParsed correction transaction while an earlier write is still blocked', async () => {
    const key = sessionKeyFor(operationA);
    // Over one megabyte of damaged JSON forces the asynchronous restore parse that rejects.
    const rawText = `{"broken":${'x'.repeat(1024 * 1024)}`;
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: { damaged: true },
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText,
      sseDropped: 0,
      sseEvents: [],
      text: rawText.slice(0, 100),
    });
    await flushPending();

    // The restore parse is stalled manually so the write transactions are created while the
    // external write lock still blocks every overlapping repository transaction.
    let rejectRestoreParse: (error: Error) => void = () => undefined;
    processJsonMock.mockImplementationOnce(
      () =>
        // The project target predates Promise.withResolvers, so the rejecter is captured manually.
        new Promise<never>((_resolve, reject) => {
          rejectRestoreParse = reject;
        }),
    );
    const hold = await holdWorkspaceWrites();
    await hold.started;
    // The spy starts after the lock transaction itself so every counted transaction is a
    // repository write transaction: one for the earlier snapshot write, one for the correction.
    const transactionSpy = vi.spyOn(IDBDatabase.prototype, 'transaction');
    try {
      // An earlier snapshot write enters the write queue and starts its transaction, which then
      // queues behind the external lock instead of completing.
      operationCache.writePersistentDebugResponse(key, {
        error: '',
        headers: [['content-type', 'application/json']],
        json: undefined,
        jsonParsed: true,
        limited: false,
        metrics: {
          contentType: 'application/json',
          duration: 51,
          requestBodySize: 0,
          requestHeaderSize: 64,
          responseBodySize: new TextEncoder().encode(rawText).byteLength,
          responseHeaderSize: 32,
          status: 200,
          statusText: 'OK',
        },
        rawText,
        sseDropped: 0,
        sseEvents: [],
        text: 'blocked write marker',
      });
      const firstFlush = flushPending();
      await vi.waitFor(() => expect(transactionSpy).toHaveBeenCalledTimes(1));
      transactionSpy.mockClear();

      // Mounting restores the damaged record; its asynchronous parse failure must commit the
      // jsonParsed correction without waiting for the blocked write transaction to complete.
      await renderOperation(operationA, 'alpha');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(processJsonMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        rejectRestoreParse(new SyntaxError('Unexpected end of JSON input'));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      // The mirrored cache already lost the marker while the database record is still locked.
      expect(operationCache.readPersistentDebugResponse(key)?.jsonParsed).toBeFalsy();
      // The correction transaction exists before the earlier write is ever released: waiting
      // for the previous flush completion here is exactly the regression this test pins down.
      await vi.waitFor(() => expect(transactionSpy).toHaveBeenCalledTimes(1));

      hold.release();
      await firstFlush;
      await hold.done;
    } finally {
      hold.release();
    }

    // Both transactions commit in creation order: the correction overwrites the earlier write's
    // jsonParsed marker instead of the other way around, so reopening never re-parses.
    const stored = await storedResponse(operationA);
    expect(stored?.jsonParsed).toBeFalsy();
    expect(stored?.rawText).toContain('broken');
  });

  it('commits the jsonParsed removal without waiting for the write queue timer', async () => {
    const key = sessionKeyFor(operationA);
    // Over one megabyte of damaged JSON forces the asynchronous restore parse that rejects.
    const rawText = `{"broken":${'x'.repeat(1024 * 1024)}`;
    expect(new TextEncoder().encode(rawText).byteLength).toBeGreaterThan(1024 * 1024);
    operationCache.writePersistentDebugResponse(key, {
      error: '',
      headers: [['content-type', 'application/json']],
      json: { damaged: true },
      limited: false,
      metrics: {
        contentType: 'application/json',
        duration: 50,
        requestBodySize: 0,
        requestHeaderSize: 64,
        responseBodySize: new TextEncoder().encode(rawText).byteLength,
        responseHeaderSize: 32,
        status: 200,
        statusText: 'OK',
      },
      rawText,
      sseDropped: 0,
      sseEvents: [],
      text: rawText.slice(0, 100),
    });
    await flushPending();

    await renderOperation(operationA, 'alpha');
    // The worker fallback rejects on the damaged payload; let the failure callback settle.
    // No manual flush and no interface switch follow: the correction must already be committed
    // inside IndexedDB when read here, long before the 150 ms queue timer could fire.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(processJsonMock).toHaveBeenCalledTimes(1);
    expect(text('json')).toBe('none');
    expect((await storedResponse(operationA))?.jsonParsed).toBeFalsy();
  });
});
