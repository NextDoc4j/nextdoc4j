// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { App } from '../../src/app';
import { createHashRoute } from '../../src/lib/hash-route';
import {
  identityKey,
  operationIdentity,
  scopeForService,
} from '../../src/features/workspace/storage/identity';
import {
  readWorkspaceRecord,
  workspaceTransaction,
} from '../../src/features/workspace/storage/database';
import type { DebugDraftRecord } from '../../src/features/workspace/storage/records';
import {
  flushPending,
  isOperationPrepared,
  prepareOperation,
  readWorkspace,
} from '../../src/features/workspace/storage/repository';
import { holdWorkspaceWrites } from '../fixtures/workspace-write-hold';

vi.mock('../../src/features/aggregation/cache/workspace', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  restoreOpenApiWorkspace: vi.fn(async () => undefined),
  saveOpenApiWorkspace: vi.fn(async () => undefined),
}));

vi.mock('../../src/features/aggregation/single-document-repository', () => {
  const document = {
    openapi: '3.0.3',
    info: { title: '调试标签验证', version: '1' },
    paths: {
      '/alpha': { get: { summary: '接口 A', responses: { 200: { description: 'OK' } } } },
      '/beta': { get: { summary: '接口 B', responses: { 200: { description: 'OK' } } } },
    },
  };
  return {
    createSingleDocumentRepository: () => ({
      getDocument: async () => document,
      getSwaggerConfig: async () => ({ urls: [] }),
      loadWorkspace: async () => ({
        document,
        mainDocument: document,
        groupDocuments: [],
        errors: [],
      }),
    }),
  };
});

vi.mock('../../src/components/code-editor', () => ({ CodeEditor: () => null }));

const emptyResponse = '发送请求后查看实时响应';

it('switches playground tabs without loading commits, restores current drafts, and cancels closed targets', async () => {
  history.replaceState(null, '', '/#/home');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  const fetch = vi.fn((url: URL) =>
    Promise.resolve(
      new Response(`response:${url.pathname}`, { headers: { 'Content-Type': 'text/plain' } }),
    ),
  );
  vi.stubGlobal('fetch', fetch);

  const scope = scopeForService();
  const alpha = operationIdentity(scope, 'get', '/alpha');
  const beta = operationIdentity(scope, 'get', '/beta');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let loadingCommits = 0;
  const loadingSelector = '.workspace-loading-sub';
  const observer = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (
          node instanceof Element &&
          (node.matches(loadingSelector) || node.querySelector(loadingSelector)) &&
          node.textContent?.includes('正在加载页面')
        )
          loadingCommits++;
  });
  const isLoading = () => host.querySelector(loadingSelector)?.textContent === '正在加载页面';
  const selectedTab = () =>
    host.querySelector('[role="tab"][aria-selected="true"] .workspace-tab-label')?.textContent;
  const open = (path: string) => {
    window.location.hash = createHashRoute({
      view: 'docs',
      debug: true,
      operationMethod: 'get',
      operationPath: path,
    });
  };
  const tab = (label: string) =>
    [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (element) => element.querySelector('.workspace-tab-label')?.textContent === label,
    );
  const click = (label: string) =>
    tab(label)!.querySelector<HTMLButtonElement>('.workspace-tab-content')!.click();
  const navigate = async (action: () => void) => {
    const changed = new Promise<void>((resolve) =>
      window.addEventListener('hashchange', () => resolve(), { once: true }),
    );
    await act(async () => {
      action();
      await changed;
    });
  };
  const switchWhileReading = async (
    action: () => void,
    target: typeof alpha,
    beforeHydration?: () => void | Promise<void>,
  ) => {
    expect(isOperationPrepared(target)).toBe(false);
    const hold = await holdWorkspaceWrites();
    await hold.started;
    try {
      await navigate(action);
      await beforeHydration?.();
    } finally {
      await act(async () => {
        hold.release();
        await hold.done;
        await prepareOperation(target);
      });
      await act(async () => vi.dynamicImportSettled());
    }
    await act(async () => flushPending());
  };
  const expectPanel = (label: string, response: string) => {
    expect(selectedTab()).toBe(label);
    expect(host.querySelector('.playground-endpoint')).not.toBeNull();
    expect(host.textContent).toContain(response);
  };
  const switchTab = async (label: string, target: typeof alpha, response: string) => {
    const previousLabel = selectedTab();
    const previousPanel = host.querySelector('.playground-endpoint');
    await switchWhileReading(
      () => click(label),
      target,
      () => {
        expect(isLoading()).toBe(false);
        expect(selectedTab()).toBe(previousLabel);
        expect(host.querySelector('.playground-endpoint')).toBe(previousPanel);
      },
    );
    expectPanel(label, response);
  };
  const send = async () => {
    await act(async () =>
      host.querySelector<HTMLButtonElement>('.playground-endpoint__send')!.click(),
    );
    await act(async () => flushPending());
  };

  try {
    await act(async () => root.render(<App />));
    await act(async () => vi.waitFor(() => expect(readWorkspace(scope)).toBeDefined()));
    await switchWhileReading(
      () => open(alpha.path),
      alpha,
      () => expect(isLoading()).toBe(true),
    );
    expectPanel('接口 A', emptyResponse);

    await switchWhileReading(() => open(beta.path), beta);
    expectPanel('接口 B', emptyResponse);
    observer.observe(host, { childList: true, subtree: true });
    await switchTab('接口 A', alpha, emptyResponse);
    await switchTab('接口 B', beta, emptyResponse);

    await send();
    expectPanel('接口 B', 'response:/beta');
    await switchTab('接口 A', alpha, emptyResponse);
    await send();
    expectPanel('接口 A', 'response:/alpha');
    await switchTab('接口 B', beta, 'response:/beta');
    await switchTab('接口 A', alpha, 'response:/alpha');
    expect(fetch).toHaveBeenCalledTimes(2);

    const betaKey = identityKey(beta);
    expect(
      (await readWorkspaceRecord<DebugDraftRecord>('debugDrafts', betaKey))?.response?.text,
    ).toContain('response:/beta');
    // Emulate a second page's clear transaction without touching this page's repository memory.
    await workspaceTransaction<void>(['debugDrafts', 'metadata'], 'readwrite', (tx, result) => {
      tx.objectStore('debugDrafts').delete(betaKey);
      tx.objectStore('metadata').put({
        appId: beta.appId,
        name: `clear:operation:${JSON.stringify([beta.serviceKey, beta.method, beta.path])}`,
        generation: 1,
      });
      result(undefined);
    });
    await switchTab('接口 B', beta, emptyResponse);
    expect(await readWorkspaceRecord('debugDrafts', betaKey)).toBeUndefined();

    for (const action of ['关闭 接口 A', '关闭其它标签页', '关闭右侧标签页', '关闭全部标签页']) {
      const closesAll = action === '关闭全部标签页';
      const nextHash = closesAll ? '#/home' : window.location.hash;
      let hashAfterClose: string | undefined;
      await switchWhileReading(
        () => click('接口 A'),
        alpha,
        async () => {
          expect(window.location.hash).toBe(
            createHashRoute({
              view: 'docs',
              debug: true,
              operationMethod: 'get',
              operationPath: alpha.path,
            }),
          );
          expectPanel('接口 B', emptyResponse);
          if (action === '关闭 接口 A') {
            await act(async () =>
              host.querySelector<HTMLButtonElement>('[aria-label="关闭 接口 A"]')!.click(),
            );
          } else {
            await act(async () =>
              tab('接口 B')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })),
            );
            const item = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
              (button) => button.textContent === action,
            )!;
            expect(item.disabled).toBe(false);
            await act(async () => item.click());
          }
          expect(tab('接口 A'), action).toBeUndefined();
          hashAfterClose = window.location.hash;
        },
      );
      expect(tab('接口 A'), action).toBeUndefined();
      expect(isOperationPrepared(alpha), action).toBe(false);
      expect(hashAfterClose, action).toBe(nextHash);
      expect(window.location.hash, action).toBe(nextHash);
      if (closesAll) {
        expect(selectedTab()).toBe('主页');
        expect(host.querySelector('.playground-endpoint')).toBeNull();
      } else {
        expectPanel('接口 B', emptyResponse);
        await switchWhileReading(() => open(alpha.path), alpha);
        await switchTab('接口 B', beta, emptyResponse);
      }
    }
    expect(loadingCommits).toBe(0);
  } finally {
    observer.disconnect();
    await act(async () => root.unmount());
    await flushPending();
    host.remove();
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
