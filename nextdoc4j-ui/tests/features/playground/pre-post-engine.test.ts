import { createCipheriv, createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeMd5,
  computeSha256,
  computeAes128Cbc,
  computeAesCbc,
  executePostResponsePipeline,
  executePreRequestPipeline,
  executeWorkflowSteps,
  extractByJsonPath,
} from '../../../src/features/playground/pre-post-engine';
import { hasAutomaticWorkflowSteps } from '../../../src/features/playground/pre-post-types';

const preContext = () => ({
  body: '{"password":"plain"}',
  headers: [],
  queryParams: [],
  onLog: vi.fn(),
  setBody: vi.fn(),
  setHeaders: vi.fn(),
  setQueryParams: vi.fn(),
});

afterEach(() => vi.unstubAllGlobals());

describe('pre/post workflow engine', () => {
  it('runs extraction, transformation and request write in order', async () => {
    const context = preContext();
    let headers: Array<{ enabled: boolean; name: string; value: string }> = [];
    await executeWorkflowSteps(
      [
        {
          id: 'extract',
          name: '提取',
          type: 'extract',
          enabled: true,
          failurePolicy: 'abort',
          source: 'response',
          path: '$.token',
          saveAs: 'token',
        },
        {
          id: 'encode',
          name: '编码',
          type: 'transform',
          enabled: true,
          failurePolicy: 'abort',
          source: 'variable',
          path: 'token',
          algorithm: 'base64',
          saveAs: 'encoded',
        },
        {
          id: 'write',
          name: '写入',
          type: 'write',
          enabled: true,
          failurePolicy: 'abort',
          source: 'variable',
          path: 'encoded',
          targetType: 'header',
          targetField: 'X-Token',
        },
      ],
      'pre-request',
      {
        ...context,
        response: { json: { token: 'hello' }, status: 200, text: '{"token":"hello"}' },
        setHeaders: (value) => {
          headers = value;
        },
      },
    );
    expect(headers).toEqual([{ enabled: true, name: 'X-Token', value: 'aGVsbG8=' }]);
  });

  it('continues after a failed step when configured', async () => {
    const onLog = vi.fn();
    await executeWorkflowSteps(
      [
        {
          id: 'bad',
          name: '缺失字段',
          type: 'extract',
          enabled: true,
          failurePolicy: 'continue',
          source: 'response',
          path: '$.missing',
          saveAs: 'x',
        },
        {
          id: 'good',
          name: '断言',
          type: 'assert',
          enabled: true,
          failurePolicy: 'abort',
          source: 'response',
          path: 'status',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '200',
        },
      ],
      'post-response',
      {
        body: '',
        headers: [],
        queryParams: [],
        response: { json: {}, status: 200, text: '{}' },
        onLog,
        setBody: vi.fn(),
        setHeaders: vi.fn(),
        setQueryParams: vi.fn(),
      },
    );
    expect(onLog).toHaveBeenCalled();
  });

  it('supports JSONPath and script cancellation', async () => {
    expect(extractByJsonPath({ body: { token: 'x' } }, '$.body.token')).toBe('x');
    const controller = new AbortController();
    vi.useFakeTimers();
    try {
      const running = executePreRequestPipeline(
        {
          steps: [
            {
              id: 'script',
              name: '脚本',
              type: 'script',
              enabled: true,
              failurePolicy: 'abort',
              scriptCode:
                'await new Promise(resolve => setTimeout(resolve, 100)); nextdoc.request.body.set("password", "late");',
            },
          ],
        },
        { ...preContext(), signal: controller.signal },
      );
      const rejection = expect(running).rejects.toMatchObject({ name: 'AbortError' });
      controller.abort();
      await rejection;
      await vi.advanceTimersByTimeAsync(100);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs post-response scripts with the new configuration shape', async () => {
    const onSecurityValuesChange = vi.fn();
    await executePostResponsePipeline(
      {
        steps: [
          {
            id: 'script',
            name: '脚本',
            type: 'script',
            enabled: true,
            failurePolicy: 'abort',
            scriptCode: 'nextdoc.security.setToken("auth", "token");',
          },
        ],
      },
      {
        response: { status: 200, json: {}, text: '{}' },
        securityValues: {},
        securityKeys: ['auth'],
        onSecurityValuesChange,
        onLog: vi.fn(),
      },
    );
    expect(onSecurityValuesChange).toHaveBeenCalledWith({ auth: 'token' });
  });
});

it.each(['token', '$.token'])('reads variable path %s', async (path) => {
  const context = preContext();
  await executeWorkflowSteps(
    [
      {
        id: '1',
        name: '提取',
        type: 'extract',
        source: 'fixed',
        value: '中文',
        saveAs: 'token',
        enabled: true,
        failurePolicy: 'abort',
      },
      {
        id: '2',
        name: '写入',
        type: 'write',
        source: 'variable',
        path,
        targetType: 'header',
        targetField: 'X-Token',
        enabled: true,
        failurePolicy: 'abort',
      },
    ],
    'pre-request',
    context,
  );
  expect(context.setHeaders).toHaveBeenCalledWith([
    { enabled: true, name: 'X-Token', value: '中文' },
  ]);
});

it('round trips UTF-8 base64 including emoji', async () => {
  const context = preContext();
  await executePreRequestPipeline(
    {
      steps: [
        {
          id: 'script',
          name: '脚本',
          type: 'script',
          enabled: true,
          failurePolicy: 'abort',
          scriptCode:
            'nextdoc.request.body.set(nextdoc.crypto.base64Decode(nextdoc.crypto.base64Encode("中文😀")));',
        },
      ],
    },
    context,
  );
  expect(context.setBody).toHaveBeenCalledWith(JSON.stringify('中文😀'));
});

it('reports failed post steps without rejecting or discarding the received response', async () => {
  const context = {
    response: { status: 200, json: {}, text: '{}' },
    securityValues: {},
    securityKeys: ['auth'],
    onLog: vi.fn(),
    onSecurityValuesChange: vi.fn(),
  };
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: '1',
          name: '断言',
          type: 'assert',
          source: 'response',
          path: 'status',
          sourcePart: 'status',
          expectedValue: '201',
          enabled: true,
          failurePolicy: 'abort',
        },
        {
          id: '2',
          name: '认证',
          type: 'write',
          source: 'fixed',
          value: 'unexpected',
          targetType: 'security',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    context,
  );
  expect(result).toEqual({
    status: 'mismatch',
    issue: {
      stepName: '断言',
      message: '预期 201，实际 200',
      expected: '201',
      actual: '200',
    },
    halted: true,
  });
  expect(context.response).toEqual({ status: 200, json: {}, text: '{}' });
  expect(context.onLog).toHaveBeenCalledWith(expect.objectContaining({ status: 'mismatch' }));
  expect(context.onSecurityValuesChange).not.toHaveBeenCalled();
});

it('keeps the execution error after continue even when a later step passes', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'bad',
          name: '缺失字段',
          type: 'extract',
          source: 'response',
          path: '$.missing',
          saveAs: 'x',
          enabled: true,
          failurePolicy: 'continue',
        },
        {
          id: 'good',
          name: '状态校验',
          type: 'assert',
          source: 'response',
          path: 'status',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '200',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
    },
  );
  expect(result).toEqual({
    status: 'error',
    issue: {
      stepName: '缺失字段',
      message: '未找到字段或变量：$.missing',
    },
    passedChecks: 1,
  });
});

it('treats a missing assert field as a mismatch with a readable reason', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'assert',
          name: '字段校验',
          type: 'assert',
          source: 'response',
          path: '$.missing',
          operator: 'equals',
          expectedValue: 'ok',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
    },
  );
  expect(result).toEqual({
    status: 'mismatch',
    issue: {
      stepName: '字段校验',
      message: '未找到字段或变量：$.missing',
      expected: 'ok',
      actual: '未找到字段或变量：$.missing',
    },
    halted: true,
  });
});

it.each([{}, { value: null }, { value: '' }])(
  'does not pass not-empty for response %j',
  async (json) => {
    const result = await executePostResponsePipeline(
      {
        steps: [
          {
            id: 'assert',
            name: '非空校验',
            type: 'assert',
            source: 'response',
            path: '$.value',
            operator: 'not-empty',
            enabled: true,
            failurePolicy: 'abort',
          },
        ],
      },
      {
        response: { status: 200, json, text: JSON.stringify(json) },
        securityValues: {},
        onLog: vi.fn(),
      },
    );
    expect(result.status).toBe('mismatch');
    expect(result.issue?.stepName).toBe('非空校验');
    expect(result.issue?.expected).toBe('非空值');
  },
);

it('treats an auxiliary request HTTP error as a mismatch, not an execution error', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 500 })));
  const onLog = vi.fn();
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'request',
          name: '辅助请求',
          type: 'request',
          endpoint: '/auth',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      origin: 'https://example.com',
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog,
    },
  );
  expect(result).toEqual({
    status: 'mismatch',
    issue: {
      stepName: '辅助请求',
      message: '辅助请求返回 HTTP 500',
      expected: 'HTTP 2xx',
      actual: 'HTTP 500',
    },
    halted: true,
  });
  expect(onLog).toHaveBeenCalledWith(expect.objectContaining({ status: 'mismatch' }));
});

it('reports a script throw as an execution error', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'script',
          name: '脚本',
          type: 'script',
          scriptCode: 'throw new Error("脚本中断")',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
    },
  );
  expect(result).toEqual({
    status: 'error',
    issue: { stepName: '脚本', message: '脚本中断' },
    halted: true,
  });
});

it('reports pass independently from an HTTP error status', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: '1',
          name: '状态校验',
          type: 'assert',
          source: 'response',
          path: 'status',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '500',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 500, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
    },
  );
  expect(result.status).toBe('passed');
});

it('reports all condition skips without treating them as a pass', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: '1',
          name: '条件提取',
          type: 'extract',
          source: 'fixed',
          value: 'value',
          saveAs: 'skipped',
          condition: { source: 'flow', path: 'missing' },
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
    },
  );
  expect(result.status).toBe('skipped');
});

it('distinguishes absent automatic steps from skipped automatic steps', () => {
  const base = {
    name: '步骤',
    type: 'assert' as const,
    failurePolicy: 'abort' as const,
  };
  expect(
    hasAutomaticWorkflowSteps({
      steps: [{ ...base, id: 'disabled', enabled: false }],
    }),
  ).toBe(false);
  expect(
    hasAutomaticWorkflowSteps({
      steps: [{ ...base, id: 'manual', enabled: true, trigger: 'manual' }],
    }),
  ).toBe(false);
  expect(
    hasAutomaticWorkflowSteps({
      steps: [{ ...base, id: 'auto', enabled: true, trigger: 'auto' }],
    }),
  ).toBe(true);
});

it('reports cancellation separately while a post step is running', async () => {
  const controller = new AbortController();
  const fetchMock = vi.fn(
    (_url: string, init: { signal?: AbortSignal }) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const running = executePostResponsePipeline(
    {
      steps: [
        {
          id: 'slow',
          name: '辅助请求',
          type: 'request',
          endpoint: '/slow',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      origin: 'https://example.com',
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog: vi.fn(),
      signal: controller.signal,
    },
  );
  controller.abort();
  await expect(running).resolves.toEqual({ status: 'cancelled' });
  expect(fetchMock).toHaveBeenCalledOnce();
});

it('does not treat ordinary script error logs as a failed step', async () => {
  const onLog = vi.fn();
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'script',
          name: '脚本',
          type: 'script',
          scriptCode: 'console.error("普通错误日志")',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: {},
      onLog,
    },
  );
  expect(onLog).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'log-error', content: expect.stringContaining('普通错误日志') }),
  );
  expect(result).toEqual({ status: 'completed' });
});

it('keeps HTTP metadata separate from JSON fields and supports nested arrays', async () => {
  const context = {
    ...preContext(),
    response: {
      status: 200,
      text: 'raw',
      json: { status: 'SUCCESS', text: 'body text', items: [{ token: 'nested' }] },
    },
  };
  await executeWorkflowSteps(
    [
      ...[
        ['status', '200'],
        ['text', 'raw'],
        ['$.status', 'SUCCESS'],
        ['$.text', 'body text'],
        ['$.items[0].token', 'nested'],
      ].map(([path, expectedValue]) => ({
        id: path,
        name: path,
        type: 'assert' as const,
        source: 'response' as const,
        sourcePart:
          path === 'status'
            ? ('status' as const)
            : path === 'text'
              ? ('text' as const)
              : ('body' as const),
        path,
        expectedValue,
        enabled: true,
        failurePolicy: 'abort' as const,
      })),
    ],
    'post-response',
    context,
  );
  expect(context.onLog.mock.calls.every(([entry]) => entry.status === 'pass')).toBe(true);
});

it('uses service routing and credentials for post-response child requests', async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
  await executePostResponsePipeline(
    {
      steps: [
        {
          id: '1',
          name: '请求',
          type: 'request',
          endpoint: '/auth',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      apiBase: '/api',
      origin: 'https://example.com',
      requestPrefix: '/service-a',
      sendBrowserCredentials: true,
      response: { status: 200, text: '{}' },
      securityValues: {},
      securityKeys: ['auth'],
      onLog: vi.fn(),
      onSecurityValuesChange: vi.fn(),
    },
  );
  expect(fetchMock).toHaveBeenCalledWith(
    'https://example.com/api/service-a/auth',
    expect.objectContaining({ credentials: 'include' }),
  );
});

it.each(['', 'abc', '中文😀', 'a'.repeat(55), 'b'.repeat(64), 'c'.repeat(129)])(
  'matches independent hash and AES vectors for %j',
  async (input) => {
    expect(computeMd5(input)).toBe(createHash('md5').update(input).digest('hex'));
    expect(computeSha256(input)).toBe(createHash('sha256').update(input).digest('hex'));
    const key = '1234567890123456';
    const iv = '6543210987654321';
    const cipher = createCipheriv('aes-128-cbc', key, iv);
    const expected = Buffer.concat([cipher.update(input, 'utf8'), cipher.final()]).toString(
      'base64',
    );
    expect(computeAes128Cbc(input, key, iv)).toBe(expected);
    expect(await computeAesCbc(input, key, iv)).toBe(expected);
  },
);

it('keeps a worker script error without a response as an execution error', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'script',
          name: '脚本',
          type: 'script',
          scriptCode: 'throw Object.assign(new SyntaxError("语法错误"), { response: undefined });',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    { response: { status: 200, json: {}, text: '{}' }, onLog: vi.fn() },
  );

  expect(result.status).toBe('error');
  expect(result.issue?.stepName).toBe('脚本');
  expect(result.issue?.message).toBe('语法错误');
  expect(result.issue?.expected).toBeUndefined();
  expect(result.issue?.actual).toBeUndefined();
});

it('does not turn a cyclic flow value mismatch into an execution error', async () => {
  const value: { self?: unknown } = {};
  value.self = value;
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'assert',
          name: '流程值校验',
          type: 'assert',
          source: 'flow',
          path: '$.value',
          operator: 'equals',
          expectedValue: '预期值',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      runtime: { flow: { value }, variables: {}, results: {} },
      onLog: vi.fn(),
    },
  );

  expect(result.status).toBe('mismatch');
  expect(result.issue?.expected).toBe('预期值');
  expect(result.issue?.message).toContain('预期值');
});

it('keeps an unreported execution error above an earlier mismatch', async () => {
  const error = new Error('执行日志异常');
  let observedMismatch = false;
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'unexpected',
          name: '状态码校验',
          type: 'assert',
          source: 'response',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '201',
          enabled: true,
          failurePolicy: 'continue',
        },
        {
          id: 'expected',
          name: '后续校验',
          type: 'assert',
          source: 'response',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '200',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      onLog: (entry) => {
        if (observedMismatch) throw error;
        if (entry.status === 'mismatch') observedMismatch = true;
      },
    },
  );

  expect(result.status).toBe('error');
  expect(result.issue?.message).toBe('执行日志异常');
  expect(result.otherIssueCount).toBe(1);
});

it.each(['$.token', '$.value'])(
  'does not disclose credentials in a mismatch at %s',
  async (path) => {
    const credential = 'private-test-credential';
    const onLog = vi.fn();
    const result = await executePostResponsePipeline(
      {
        steps: [
          {
            id: 'assert',
            name: '字段校验',
            type: 'assert',
            source: 'response',
            path,
            operator: 'equals',
            expectedValue: 'different',
            enabled: true,
            failurePolicy: 'abort',
          },
        ],
      },
      {
        response: { status: 200, json: { token: credential, value: credential }, text: '{}' },
        securityValues: { Authorization: credential },
        onLog,
      },
    );

    expect(result.status).toBe('mismatch');
    expect(JSON.stringify(result)).not.toContain(credential);
    expect(onLog.mock.calls.map(([entry]) => entry.content).join('\n')).not.toContain(credential);
  },
);

it.each([0, 200])(
  'does not describe a script error carrying status %i as an HTTP mismatch',
  async (status) => {
    const result = await executePostResponsePipeline(
      {
        steps: [
          {
            id: 'script',
            name: '脚本',
            type: 'script',
            enabled: true,
            failurePolicy: 'abort',
            scriptCode: `throw Object.assign(new Error("脚本异常"), { response: { status: ${status} } });`,
          },
        ],
      },
      { response: { status: 200, json: {}, text: '{}' }, onLog: vi.fn() },
    );

    expect(result.status).toBe('error');
    expect(result.issue?.message).toBe('脚本异常');
    expect(result.issue?.expected).toBeUndefined();
    expect(result.issue?.actual).toBeUndefined();
  },
);

it('keeps public HTTP status comparisons visible independently of credentials', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'assert',
          name: '状态码校验',
          type: 'assert',
          source: 'response',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '201',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      securityValues: { ApiKey: '201' },
      onLog: vi.fn(),
    },
  );

  expect(result.status).toBe('mismatch');
  expect(result.issue?.expected).toBe('201');
  expect(result.issue?.actual).toBe('200');
});

it('preserves an unmet check when writing its display log fails', async () => {
  const result = await executePostResponsePipeline(
    {
      steps: [
        {
          id: 'assert',
          name: '状态码校验',
          type: 'assert',
          source: 'response',
          sourcePart: 'status',
          operator: 'equals',
          expectedValue: '201',
          enabled: true,
          failurePolicy: 'abort',
        },
      ],
    },
    {
      response: { status: 200, json: {}, text: '{}' },
      onLog: () => {
        throw new Error('日志写入异常');
      },
    },
  );

  expect(result.status).toBe('error');
  expect(result.issue?.message).toBe('日志写入异常');
  expect(result.otherIssueCount).toBe(1);
});
