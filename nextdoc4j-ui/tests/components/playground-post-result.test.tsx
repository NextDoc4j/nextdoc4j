// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from '../../src/components/segmented-control';
import { PostResultIndicator } from '../../src/features/playground/post-result-indicator';
import {
  createWorkflowStep,
  type ConsoleLogEntry,
  type PostResponseResult,
  type PrePostPhaseConfig,
  type WorkflowStep,
} from '../../src/features/playground/pre-post-types';
import { usePlaygroundRequest } from '../../src/features/playground/use-playground-request';
import type { ApiOperation, OpenApiDocument } from '../../src/types/openapi';

vi.mock('../../src/components/code-editor', () => ({
  CodeEditor: (props: { value: string }) => <pre data-testid="editor">{props.value}</pre>,
}));

const operation: ApiOperation = { group: 'users', method: 'post', path: '/users', responses: {} };
const openApiDocument: OpenApiDocument = { paths: { '/users': { post: operation } } };
const logs: ConsoleLogEntry[] = [];
const setFeedback = vi.fn();
let host: HTMLDivElement;
let root: Root;
let controls: ReturnType<typeof usePlaygroundRequest>;

const debugRequest = {
  body: undefined,
  bodyKind: 'json' as const,
  bodyPreview: '{}',
  cookies: [],
  formFields: [],
  formFiles: [],
  headers: new Headers({ 'content-type': 'application/json' }),
  method: 'POST',
  url: new URL('https://example.test/api/users'),
  urlEncodedFields: [],
};

/** Renders post-processing lifecycle state through the request hook's public contract. */
function Harness({
  postResponseConfig,
  manualStep,
}: {
  postResponseConfig: PrePostPhaseConfig;
  manualStep: WorkflowStep;
}) {
  controls = usePlaygroundRequest({
    request: debugRequest,
    sendBrowserCredentials: false,
    setFeedback,
    contentType: 'application/json',
    workflowScope: 'post-result-test',
    sessionKey:
      'nextdoc4j:workspace:draft:%5B%22post-result-test%22%2C%22single-app%22%5D:post:%2Fusers:__session__',
    debugCacheEnabled: false,
    setFlowData: vi.fn(),
    preRequestConfig: { steps: [] },
    timeoutSeconds: 30,
    requestTab: 'post-response',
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
    appendLog: (entry) => logs.push(entry),
    flushLogs: vi.fn(),
    pathOverride: undefined,
    requestBaseUrl: 'https://example.test/api',
    setResponseTab: vi.fn(),
    operation,
    excludedParameters: [],
    postResponseConfig,
    settingsOpen: false,
  });
  return (
    <div>
      <button data-testid="send" onClick={() => void controls.send()} type="button">
        发送
      </button>
      <button
        data-testid="manual"
        onClick={() => void controls.runManualStep(manualStep)}
        type="button"
      >
        手动步骤
      </button>
      <div data-testid="post-status">
        {controls.postProcessing ? 'processing' : (controls.postResult?.status ?? 'none')}
      </div>
      <div data-testid="post-issue">
        {controls.postResult?.issue
          ? `${controls.postResult.issue.stepName}|${controls.postResult.issue.message}|${controls.postResult.issue.expected ?? ''}|${controls.postResult.issue.actual ?? ''}`
          : ''}
      </div>
      <pre data-testid="response">{controls.responseText}</pre>
      <div data-testid="error">{controls.responseError}</div>
      <div data-testid="http">{controls.responseMetrics?.status ?? ''}</div>
      <div data-testid="sending">{String(controls.sending)}</div>
    </div>
  );
}

const text = (testId: string) => host.querySelector(`[data-testid="${testId}"]`)!.textContent;
const clickSend = () => host.querySelector<HTMLButtonElement>('[data-testid="send"]')!.click();

const assertConfig = (expectedValue: string): PrePostPhaseConfig => ({
  steps: [
    {
      ...createWorkflowStep('assert', 'post-response'),
      id: 'assert',
      name: '断言',
      source: 'response',
      sourcePart: 'status',
      path: 'status',
      operator: 'equals',
      expectedValue,
    },
  ],
});

const slowRequestConfig: PrePostPhaseConfig = {
  steps: [
    {
      ...createWorkflowStep('request', 'post-response'),
      id: 'slow',
      name: '辅助请求',
      endpoint: '/slow',
    },
  ],
};

const manualStep: WorkflowStep = {
  ...createWorkflowStep('assert', 'post-response'),
  id: 'manual-assert',
  name: '手动断言',
  trigger: 'manual',
  source: 'response',
  sourcePart: 'status',
  path: 'status',
  operator: 'equals',
  expectedValue: '599',
};

const jsonResponse = () =>
  new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const abortableSlowFetch = vi.fn((url: string | URL, init?: RequestInit) => {
  if (String(url).includes('/slow'))
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('Aborted', 'AbortError')),
      );
    });
  return Promise.resolve(jsonResponse());
});

interface IndicatorProps {
  hasAutomaticSteps?: boolean;
  postProcessing?: boolean;
  postResult?: PostResponseResult;
}

const renderIndicator = async (
  props: IndicatorProps,
  onChange: (value: 'response' | 'console') => void = vi.fn(),
) => {
  await act(async () =>
    root.render(
      <SegmentedControl<'response' | 'console'>
        ariaLabel="响应查看区域"
        autoWidth
        onChange={onChange}
        options={[
          { label: '实时响应', value: 'response' },
          {
            label: (
              <span className="playground-tab-label">
                <span>控制台 3</span>
                <PostResultIndicator
                  hasAutomaticSteps={props.hasAutomaticSteps ?? true}
                  postProcessing={props.postProcessing ?? false}
                  postResult={props.postResult}
                />
              </span>
            ),
            value: 'console',
          },
        ]}
        value="response"
      />,
    ),
  );
  return onChange;
};

const consoleButton = () => host.querySelectorAll<HTMLButtonElement>('button')[1];
const postTooltip = () =>
  document.querySelector<HTMLElement>('.global-tooltip.playground-post-result-tooltip');
/** Flushes scheduled tooltip animation updates inside React's act boundary. */
const settleTooltipFrame = () =>
  act(async () => {
    vi.advanceTimersToNextFrame();
  });

const hoverConsole = async () => {
  await act(async () => {
    consoleButton()
      .querySelector('.playground-post-result')!
      .dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  });
  await settleTooltipFrame();
  await vi.waitFor(() => expect(postTooltip()).not.toBeNull());
};

const mismatchResult: PostResponseResult = {
  status: 'mismatch',
  issue: {
    stepName: '断言',
    message: '预期 201，实际 200',
    expected: '201',
    actual: '200',
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  sessionStorage.clear();
  logs.length = 0;
  setFeedback.mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  document.querySelectorAll('.global-tooltip').forEach((element) => element.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('playground post-processing result', () => {
  it('keeps the HTTP response visible while post steps run and after they are cancelled', async () => {
    vi.stubGlobal('fetch', abortableSlowFetch);
    await act(async () =>
      root.render(<Harness postResponseConfig={slowRequestConfig} manualStep={manualStep} />),
    );
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('processing'));
    expect(text('http')).toBe('200');
    expect(text('response')).toContain('"ok": true');
    expect(text('error')).toBe('');
    expect(text('sending')).toBe('true');

    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('cancelled'));
    await vi.waitFor(() => expect(text('sending')).toBe('false'));
    expect(text('http')).toBe('200');
    expect(text('response')).toContain('"ok": true');
    expect(text('error')).toBe('');
  });

  it('reports an assertion mismatch without hiding HTTP 200 or the response', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse()));
    await act(async () =>
      root.render(<Harness postResponseConfig={assertConfig('201')} manualStep={manualStep} />),
    );
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('mismatch'));
    expect(text('http')).toBe('200');
    expect(text('post-issue')).toBe('断言|预期 201，实际 200|201|200');
    expect(text('response')).toContain('"ok": true');
    expect(text('error')).toBe('');
    expect(logs).toContainEqual(
      expect.objectContaining({
        phase: 'post',
        status: 'mismatch',
        content: expect.stringContaining('[断言] 预期 201，实际 200'),
      }),
    );
  });

  it('clears the previous post result when a new send starts', async () => {
    const fetchMock = vi.fn((url: string | URL, init?: RequestInit) => {
      if (String(url).includes('/slow'))
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        });
      return Promise.resolve(jsonResponse());
    });
    vi.stubGlobal('fetch', fetchMock);
    await act(async () =>
      root.render(<Harness postResponseConfig={assertConfig('201')} manualStep={manualStep} />),
    );
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('mismatch'));

    const nextConfig: PrePostPhaseConfig = {
      steps: [
        {
          ...createWorkflowStep('assert', 'post-response'),
          id: 'assert',
          name: '断言',
          source: 'response',
          sourcePart: 'status',
          path: 'status',
          operator: 'equals',
          expectedValue: '200',
        },
        {
          ...createWorkflowStep('request', 'post-response'),
          id: 'slow',
          name: '辅助请求',
          endpoint: '/slow',
        },
      ],
    };
    await act(async () =>
      root.render(<Harness postResponseConfig={nextConfig} manualStep={manualStep} />),
    );
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('processing'));
    expect(text('post-issue')).toBe('');
    expect(text('response')).toContain('"ok": true');
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('cancelled'));
    await vi.waitFor(() => expect(text('sending')).toBe('false'));
  });

  it('does not let a manual single step replace the last post-processing result', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse()));
    await act(async () =>
      root.render(<Harness postResponseConfig={assertConfig('200')} manualStep={manualStep} />),
    );
    await act(async () => clickSend());
    await vi.waitFor(() => expect(text('post-status')).toBe('passed'));
    expect(controls.postResult).toEqual({ status: 'passed', passedChecks: 1 });

    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="manual"]')!.click());
    await vi.waitFor(() =>
      expect(setFeedback).toHaveBeenCalledWith(expect.stringContaining('预期 599')),
    );
    expect(controls.postResult).toEqual({ status: 'passed', passedChecks: 1 });
    expect(text('post-issue')).toBe('');
  });
});

describe('post-result indicator', () => {
  it('renders a fixed icon inside the real console option without nested buttons', async () => {
    const onChange = await renderIndicator({ postResult: mismatchResult });
    const option = consoleButton();
    expect(option.querySelectorAll('button')).toHaveLength(0);
    expect(option.querySelector('.playground-post-result')).not.toBeNull();
    expect(option.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
      '校验不符合预期：断言，预期 201，实际 200',
    );
    await act(async () => option.click());
    expect(onChange).toHaveBeenCalledWith('console');
  });

  it('shows the first mismatch with bounded expected and actual values on hover', async () => {
    await renderIndicator({
      postResult: { ...mismatchResult, otherIssueCount: 2, halted: true },
    });
    await hoverConsole();
    const content = postTooltip()?.textContent ?? '';
    expect(content).toContain('校验不符合预期');
    expect(content).toContain('断言');
    expect(content).toContain('预期');
    expect(content).toContain('201');
    expect(content).toContain('实际');
    expect(content).toContain('200');
    expect(content).toContain('另有 2 项不符或异常');
    expect(content).not.toContain('后置失败');
    expect(content).not.toContain('$ equals');
  });

  it('shows an execution error with the step and reason', async () => {
    await renderIndicator({
      postResult: {
        status: 'error',
        issue: { stepName: '脚本', message: '脚本中断' },
      },
    });
    await hoverConsole();
    const content = postTooltip()?.textContent ?? '';
    expect(content).toContain('后置执行异常');
    expect(content).toContain('脚本');
    expect(content).toContain('脚本中断');
  });

  it('does not claim all configured checks passed when some were skipped', async () => {
    await renderIndicator({
      postResult: { status: 'passed', passedChecks: 2, skippedSteps: 1 },
    });
    await hoverConsole();
    const content = postTooltip()?.textContent ?? '';
    expect(content).toContain('校验符合预期');
    expect(content).toContain('已执行的 2 项校验均符合预期');
    expect(content).toContain('已跳过 1 个条件不满足的步骤');
  });

  it('opens on keyboard focus and closes on Escape', async () => {
    await renderIndicator({ postResult: mismatchResult });
    await act(async () => consoleButton().focus());
    await settleTooltipFrame();
    await vi.waitFor(() => expect(postTooltip()).not.toBeNull());
    await vi.waitFor(() => expect(postTooltip()?.classList.contains('is-visible')).toBe(true));
    await act(async () => {
      consoleButton().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await vi.waitFor(() => expect(postTooltip()?.classList.contains('is-visible')).toBe(false));
  });

  it('shows a new result when the console option is already focused', async () => {
    await renderIndicator({});
    await act(async () => consoleButton().focus());
    await renderIndicator({ postResult: mismatchResult });
    await settleTooltipFrame();

    expect(document.activeElement).toBe(consoleButton());
    await vi.waitFor(() => expect(postTooltip()?.textContent).toContain('校验不符合预期'));
    expect(postTooltip()?.textContent).toContain('201');
    expect(postTooltip()?.textContent).toContain('200');
  });

  it.each([
    [{ status: 'passed', passedChecks: 1 }, '校验符合预期'],
    [{ status: 'completed' }, '后置处理完成'],
    [{ status: 'skipped', skippedSteps: 1 }, '后置步骤已跳过'],
    [{ status: 'cancelled' }, '后置处理已取消'],
  ] as Array<[PostResponseResult, string]>)('announces %j as %s', async (postResult, title) => {
    await renderIndicator({ postResult });
    expect(consoleButton().querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(title);
  });

  it('shows a spinner while post-processing runs', async () => {
    await renderIndicator({ postProcessing: true });
    expect(consoleButton().querySelector('.playground-post-result__spinner')).not.toBeNull();
    expect(consoleButton().querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
      '后置处理中',
    );
  });

  it('adds no icon or placeholder without automatic steps or a result', async () => {
    await renderIndicator({ hasAutomaticSteps: false, postResult: mismatchResult });
    expect(host.querySelector('.playground-post-result')).toBeNull();
    expect(consoleButton().textContent).toBe('控制台 3');

    await renderIndicator({});
    expect(host.querySelector('.playground-post-result')).toBeNull();
    expect(consoleButton().textContent).toBe('控制台 3');
  });
});

it.each(['scroll', 'resize'])(
  'reopens the tooltip after %s on the next hover',
  async (eventName) => {
    await renderIndicator({ postResult: mismatchResult });
    await hoverConsole();
    expect(postTooltip()?.classList.contains('is-visible')).toBe(true);

    await act(async () => window.dispatchEvent(new Event(eventName)));
    expect(postTooltip()?.classList.contains('is-visible')).toBe(false);

    await hoverConsole();
    expect(postTooltip()?.classList.contains('is-visible')).toBe(true);
    expect(postTooltip()?.textContent).toContain('201');
    expect(postTooltip()?.textContent).toContain('200');
  },
);
