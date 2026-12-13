import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { getApiBase } from '../../lib/http';
import type { ApiOperation, OpenApiDocument } from '../../types/openapi';
import { toPrettyJson } from '../openapi/utils';
import type { ResolvedSecurityScheme } from '../security/security';
import { formatPlaygroundXml } from './body-format';
import { parameterKey } from './parameter-overrides';
import {
  createWorkflowRuntime,
  executePostResponsePipeline,
  executePreRequestPipeline,
  executeWorkflowSteps,
} from './pre-post-engine';
import type {
  ConsoleLogEntry,
  PostResponseResult,
  PrePostPhaseConfig,
  WorkflowRuntime,
  WorkflowStep,
} from './pre-post-types';
import { canRunWorkflowStepManually, hasAutomaticWorkflowSteps } from './pre-post-types';
import {
  applyPathParameters,
  buildDebugRequest,
  canApplyBrowserCookies,
  createBrowserCookies,
} from './request';
import {
  collectAuthSecrets,
  hasDebugResponseContent,
  mergeAuthSecrets,
  type AuthSecrets,
  type DebugResponseCache,
  type RequestSnapshot,
} from './response-cache';
import {
  clearPersistentDebugResponse,
  hasPersistentDebugResponse,
  readPersistentDebugGeneration,
  readPersistentDebugResponse,
  writePersistentDebugResponse,
} from '../workspace/storage/operation-cache';
import type { ClearGeneration } from '../workspace/storage/records';
import { flushPending, reportPersistenceFailure } from '../workspace/storage/repository';
import { consumeSseStream, parseDebugResponse } from './response';
import { processResponseJson } from './response-processing';
import {
  formatBytes,
  formatResponseSource,
  getDownloadFileName,
  getResourceTiming,
  measureRequestBody,
  measureText,
  type ResponseMetrics,
} from './response-metrics';
import { largeResponseBytes, truncateResponsePreview } from './response-preview';
import { SseBuffer } from './sse-buffer';
import type { DebugBodyKind, DebugFileField, DebugParameter, SseEvent } from './types';
import { readWorkflowSession, writeWorkflowSession } from './workflow-session';

export type { RequestSnapshot } from './response-cache';

export type PlaygroundRequestControls = ReturnType<typeof usePlaygroundRequest>;

type ResponseTab = 'headers' | 'request' | 'response' | 'console';

/** Writes one display snapshot into the repository unless caching is off or nothing exists yet.
 * @param entry Latest panel state plus the cache switch, session key and streaming flag.
 * @returns Nothing; streaming panels wait for the final write after the stream ends.
 */
const persistPanelSnapshot = (entry: {
  cache: DebugResponseCache | undefined;
  enabled: boolean;
  generation: ClearGeneration | undefined;
  sessionKey: string;
  streaming: boolean;
}) => {
  if (!entry.cache || !entry.enabled || entry.streaming) return;
  // Only meaningful content is ever mirrored; resetResponse clears the record explicitly.
  if (!hasDebugResponseContent(entry.cache)) return;
  writePersistentDebugResponse(entry.sessionKey, entry.cache, entry.generation);
};

interface Inputs {
  request: {
    body: BodyInit | undefined;
    bodyKind: DebugBodyKind;
    bodyPreview: string;
    cookies: DebugParameter[];
    formFields: DebugParameter[];
    formFiles: DebugFileField[];
    headers: Headers;
    method: string;
    url: URL;
    urlEncodedFields: DebugParameter[];
  };
  sendBrowserCredentials: boolean;
  setFeedback: (message: string) => void;
  contentType: string;
  workflowScope: string;
  setFlowData: Dispatch<SetStateAction<Pick<WorkflowRuntime, 'flow' | 'results'>>>;
  preRequestConfig: PrePostPhaseConfig;
  timeoutSeconds: number;
  requestTab: 'body' | 'headers' | 'pre-request' | 'post-response' | 'params' | 'cookies';
  body: string;
  bodyKind: DebugBodyKind;
  pathParams: DebugParameter[];
  formFields: DebugParameter[];
  urlEncodedFields: DebugParameter[];
  effectiveQuery: DebugParameter[];
  requestPrefix: string;
  securityValues: Record<string, string>;
  securitySchemes: ResolvedSecurityScheme[];
  document: OpenApiDocument;
  binaryFile: File | undefined;
  formFiles: DebugFileField[];
  formFileEnabled: Record<string, boolean>;
  onSecurityValuesChange: (values: Record<string, string>) => void;
  appendLog: (entry: ConsoleLogEntry) => void;
  flushLogs: () => void;
  pathOverride: string | undefined;
  requestBaseUrl: string;
  setResponseTab: Dispatch<SetStateAction<ResponseTab>>;
  operation: ApiOperation;
  excludedParameters: { in: 'header' | 'query' | 'cookie'; name: string }[];
  postResponseConfig: PrePostPhaseConfig;
  settingsOpen: boolean;
  sessionKey: string;
  debugCacheEnabled: boolean;
}
/** Owns PlaygroundRequest state and lifecycle for its caller.
 * @param input Explicit domain inputs and callbacks.
 * @returns Derived state and operations consumed by the composing view.
 */
export function usePlaygroundRequest({
  request,
  sendBrowserCredentials,
  setFeedback,
  contentType,
  workflowScope,
  setFlowData,
  preRequestConfig,
  timeoutSeconds,
  requestTab,
  body,
  bodyKind,
  pathParams,
  formFields,
  urlEncodedFields,
  effectiveQuery,
  requestPrefix,
  securityValues,
  securitySchemes,
  document,
  binaryFile,
  formFiles,
  formFileEnabled,
  onSecurityValuesChange,
  appendLog,
  flushLogs,
  pathOverride,
  requestBaseUrl,
  setResponseTab,
  operation,
  excludedParameters,
  postResponseConfig,
  settingsOpen,
  sessionKey,
  debugCacheEnabled,
}: Inputs) {
  // Restoration mirrors the request draft: one repository read per mount, only while caching is on.
  const restoredResponse = useMemo(
    () => (debugCacheEnabled ? readPersistentDebugResponse(sessionKey) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [responseText, setResponseText] = useState(() => restoredResponse?.text ?? '');
  const [responseRawText, setResponseRawText] = useState(() => restoredResponse?.rawText ?? '');
  const [responseJson, setResponseJson] = useState<unknown>(() => restoredResponse?.json);
  const [responseLimited, setResponseLimited] = useState(() => restoredResponse?.limited ?? false);
  const [formattingResponse, setFormattingResponse] = useState(false);
  const [responseHeaders, setResponseHeaders] = useState<Array<[string, string]>>(
    () => restoredResponse?.headers ?? [],
  );
  const [responseMetrics, setResponseMetrics] = useState<ResponseMetrics | undefined>(
    () => restoredResponse?.metrics,
  );
  const [responseError, setResponseError] = useState(() => restoredResponse?.error ?? '');
  const [sseEvents, setSseEvents] = useState<SseEvent[]>(() => restoredResponse?.sseEvents ?? []);
  const [sseDropped, setSseDropped] = useState(() => restoredResponse?.sseDropped ?? 0);
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [postProcessing, setPostProcessing] = useState(false);
  const [postResult, setPostResult] = useState<PostResponseResult | undefined>(
    () => restoredResponse?.postResult,
  );
  const [sentRequest, setSentRequest] = useState<RequestSnapshot | undefined>(
    () => restoredResponse?.sentRequest,
  );
  const activeRequestRef = useRef<AbortController | undefined>(undefined);
  const requestTimerRef = useRef<number | undefined>(undefined);
  const previewController = useRef<AbortController | undefined>(undefined);
  // Credentials entered before the request is built, used to redact everything that persists.
  const authSecretsRef = useRef<AuthSecrets>({ hasShortCredentials: false, redactable: [] });
  // Whether the asynchronous large-JSON restore is still running; false once parsing settled.
  // Seeding from the restored snapshot keeps the very first mirror write marked: the layout
  // mirror runs before the passive scheduling effect on mount, so it would otherwise strip
  // the jsonParsed marker before the worker parse even starts.
  const restoreJsonPendingRef = useRef(
    Boolean(
      restoredResponse?.jsonParsed &&
      restoredResponse.json === undefined &&
      restoredResponse.rawText,
    ),
  );
  const errorFromScriptRef = useRef(false);
  // Latest unpublished stream contents so switching away mid-batch loses no events.
  const streamSnapshotRef = useRef<
    (() => { dropped: number; events: SseEvent[]; raw: string }) | undefined
  >(undefined);
  const restoreJsonTokenRef = useRef(0);
  const snapshotGenerationRef = useRef<ClearGeneration | undefined>(
    readPersistentDebugGeneration(sessionKey),
  );
  const resetScopeRef = useRef(`${operation.method} ${operation.path} ${workflowScope}`);
  useEffect(() => {
    const scope = `${operation.method} ${operation.path} ${workflowScope}`;
    // State initializers already restored this operation on mount; only a real scope change resets.
    if (resetScopeRef.current !== scope) {
      restoreJsonTokenRef.current += 1;
      restoreJsonPendingRef.current = false;
      authSecretsRef.current = { hasShortCredentials: false, redactable: [] };
      errorFromScriptRef.current = false;
      streamSnapshotRef.current = undefined;
      setSending(false);
      setStreaming(false);
      setPostProcessing(false);
      setPostResult(undefined);
      setFormattingResponse(false);
      setResponseText('');
      setResponseRawText('');
      setResponseJson(undefined);
      setResponseMetrics(undefined);
      setResponseHeaders([]);
      setResponseError('');
      setResponseLimited(false);
      setSseEvents([]);
      setSseDropped(0);
      setSentRequest(undefined);
    }
    resetScopeRef.current = scope;
    return () => {
      window.clearTimeout(requestTimerRef.current);
      activeRequestRef.current?.abort();
      activeRequestRef.current = undefined;
      previewController.current?.abort();
      previewController.current = undefined;
      // Unmounting or switching interfaces invalidates any restored-JSON parse still in flight,
      // so its late success or failure can neither write the cache nor update state afterwards.
      restoreJsonTokenRef.current += 1;
    };
  }, [operation.method, operation.path, workflowScope]);
  const latestWriteRef = useRef({
    cache: undefined as DebugResponseCache | undefined,
    enabled: debugCacheEnabled,
    generation: snapshotGenerationRef.current,
    sessionKey,
    streaming,
  });
  useLayoutEffect(() => {
    const cache: DebugResponseCache = {
      authSecrets: authSecretsRef.current,
      error: responseError,
      errorFromScript: errorFromScriptRef.current,
      headers: responseHeaders,
      json: responseJson,
      // A restored large JSON stays marked while its asynchronous parse is pending so mirror
      // and unmount writes can never strip the marker the remount parse relies on; send and
      // reset clear the pending flag together with the token invalidation.
      jsonParsed: responseJson !== undefined || restoreJsonPendingRef.current ? true : undefined,
      limited: responseLimited,
      metrics: responseMetrics,
      postResult,
      rawText: responseRawText,
      sentRequest,
      sseDropped,
      sseEvents,
      text: responseText,
    };
    latestWriteRef.current = {
      cache,
      enabled: debugCacheEnabled,
      generation: snapshotGenerationRef.current,
      sessionKey,
      streaming,
    };
    persistPanelSnapshot(latestWriteRef.current);
  });
  useEffect(
    () => () => {
      // Leaving the interface or closing its tab persists the final state once, even mid-stream.
      const entry = { ...latestWriteRef.current, streaming: false };
      const streamSnapshot = streamSnapshotRef.current?.();
      if (entry.cache && streamSnapshot)
        entry.cache = {
          ...entry.cache,
          rawText: streamSnapshot.raw,
          sseDropped: streamSnapshot.dropped,
          sseEvents: streamSnapshot.events,
        };
      persistPanelSnapshot(entry);
    },
    [],
  );

  /** Parses a restored large JSON response without blocking rendering.
   * @param snapshot Restored snapshot whose json stayed unparsed because of its size.
   * @returns Nothing; fills the JSON view later unless the panel moved on meanwhile.
   */
  const scheduleRestoredJsonParse = (snapshot: DebugResponseCache) => {
    if (!snapshot.jsonParsed || snapshot.json !== undefined || !snapshot.rawText) return;
    restoreJsonTokenRef.current += 1;
    const token = restoreJsonTokenRef.current;
    restoreJsonPendingRef.current = true;
    const controller = new AbortController();
    void processResponseJson(snapshot.rawText, controller.signal).then(
      (value) => {
        if (token !== restoreJsonTokenRef.current) return;
        restoreJsonPendingRef.current = false;
        setResponseJson(value);
      },
      // A record damaged in storage simply stays on its text display. Because failure triggers
      // no re-render, the mirrored cache and the persisted record still carry the jsonParsed
      // marker of the pending parse; both are corrected synchronously so leaving the interface
      // or refreshing the page cannot revive them into an endless parse loop.
      () => {
        if (token !== restoreJsonTokenRef.current) return;
        restoreJsonPendingRef.current = false;
        const latest = latestWriteRef.current;
        if (!latest.cache) return;
        latestWriteRef.current = {
          ...latest,
          cache: { ...latest.cache, jsonParsed: undefined },
        };
        persistPanelSnapshot(latestWriteRef.current);
        // The correction must be committed before the user can leave or refresh, so the write
        // queue is flushed now instead of waiting for its 150 ms timer or the page-hide flush.
        void flushPending().catch(reportPersistenceFailure);
      },
    );
  };
  useEffect(() => {
    // Mount restoration defers its large JSON parse exactly like a fresh response would.
    if (restoredResponse) scheduleRestoredJsonParse(restoredResponse);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const restoreAppliedRef = useRef(Boolean(restoredResponse));
  useEffect(() => {
    // Enabling the cache later restores the persisted response only while the panel is untouched.
    if (!debugCacheEnabled) {
      restoreAppliedRef.current = false;
      return;
    }
    if (restoreAppliedRef.current) return;
    restoreAppliedRef.current = true;
    if (activeRequestRef.current) return;
    const snapshot = readPersistentDebugResponse(sessionKey);
    if (!hasDebugResponseContent(snapshot)) return;
    snapshotGenerationRef.current = readPersistentDebugGeneration(sessionKey);
    setResponseText(snapshot!.text);
    setResponseRawText(snapshot!.rawText);
    setResponseJson(snapshot!.json);
    setResponseLimited(snapshot!.limited);
    setResponseHeaders(snapshot!.headers);
    setResponseMetrics(snapshot!.metrics);
    setResponseError(snapshot!.error);
    setSseEvents(snapshot!.sseEvents);
    setSseDropped(snapshot!.sseDropped);
    setPostResult(snapshot!.postResult);
    setSentRequest(snapshot!.sentRequest);
    scheduleRestoredJsonParse(snapshot!);
  }, [debugCacheEnabled, sessionKey]);
  useEffect(() => () => previewController.current?.abort(), [responseRawText]);
  /**
   * Applies editable Cookies within browser same-origin constraints.
   *
   * @param target Final request snapshot after workflow changes.
   * @returns Whether the network request may continue.
   */
  const applyCookies = (target = request) => {
    if (!sendBrowserCredentials || !target.cookies.length) return true;
    if (!canApplyBrowserCookies(target.url, window.location.origin)) {
      setFeedback('跨域请求无法由浏览器写入 Cookie，请在目标域预先完成认证');
      return false;
    }
    createBrowserCookies(target.cookies).forEach((value) => {
      globalThis.document.cookie = value;
    });
    return true;
  };

  /**
   * Downloads response data through a temporary object URL.
   *
   * @param blob Response data.
   * @param fileName Download filename.
   * @returns Nothing after triggering the browser download.
   */
  const downloadBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const anchor = globalThis.document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  /** Captures the effective request independently from later edits.
   * @param targetRequest Final browser request whose headers and body are displayed.
   * @returns Immutable application request snapshot.
   */
  const createSnapshot = (targetRequest = request): RequestSnapshot => ({
    body: targetRequest.bodyPreview,
    contentType,
    cookies: targetRequest.cookies.map((item) => ({ ...item })),
    headers: [...targetRequest.headers.entries()],
    method: targetRequest.method,
    sentAt: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    url: targetRequest.url.toString(),
  });

  /** Stores explicit flow changes in the current service's page session.
   * @param data Flow variables and retained manual step results.
   * @returns Nothing; updates the shared flow and its visible snapshot.
   */
  const saveFlow = (data: Pick<WorkflowRuntime, 'flow' | 'results'>) => {
    writeWorkflowSession(workflowScope, data);
    setFlowData(readWorkflowSession(workflowScope));
  };

  /** Executes a manual auxiliary step without sending the main interface.
   * @param step User-selected manual request or script.
   * @returns Completion after recording its output, or a visible error.
   */
  const runManualStep = async (step: WorkflowStep) => {
    if (activeRequestRef.current || !step.enabled) return;
    if (!canRunWorkflowStepManually(step)) {
      setFeedback('该步骤需要随主请求自动执行，请修改执行方式');
      return;
    }
    const nextController = new AbortController();
    activeRequestRef.current = nextController;
    setSending(true);
    const session = readWorkflowSession(workflowScope);
    const runtime = createWorkflowRuntime(session.flow, session.results);
    // Refreshing an auxiliary result invalidates user input captured for the old result.
    for (const input of preRequestConfig.steps.filter(
      (item) => item.type === 'input' && item.resultStepId === step.id,
    )) {
      if (input.path) delete runtime.flow[input.path];
    }
    delete runtime.results[step.id];
    if (step.saveAs && step.scope === 'flow') delete runtime.flow[step.saveAs];
    saveFlow({ flow: runtime.flow, results: runtime.results });
    const timeout = (requestTimerRef.current = window.setTimeout(
      () => nextController.abort(),
      timeoutSeconds * 1000,
    ));
    try {
      await executeWorkflowSteps(
        [step],
        requestTab === 'post-response' ? 'post-response' : 'pre-request',
        {
          body,
          bodyKind,
          pathParams,
          formFields,
          urlEncodedFields,
          cookies: request.cookies,
          headers: [...request.headers].map(([name, value]) => ({ enabled: true, name, value })),
          queryParams: effectiveQuery,
          runtime,
          apiBase: getApiBase(),
          origin: window.location.origin,
          requestPrefix,
          sendBrowserCredentials,
          securityValues,
          securityKeys: securitySchemes.map((item) => item.key),
          securitySchemes: document.components?.securitySchemes,
          files: [
            ...(binaryFile ? [{ name: binaryFile.name, file: binaryFile }] : []),
            ...formFiles
              .filter((item) => formFileEnabled[item.name] !== false)
              .map((item) => ({ name: item.name, file: item.file })),
          ],
          response: responseMetrics
            ? {
                status: responseMetrics.status,
                json: responseJson,
                text: responseRawText,
                headers: Object.fromEntries(responseHeaders),
              }
            : undefined,
          manualStepId: step.id,
          signal: nextController.signal,
          setBody: () => undefined,
          setHeaders: () => undefined,
          setQueryParams: () => undefined,
          onSecurityValuesChange: (values) => {
            if (activeRequestRef.current === nextController && !nextController.signal.aborted)
              onSecurityValuesChange(values);
          },
          onLog: (entry) => {
            if (activeRequestRef.current === nextController) appendLog(entry);
          },
        },
      );
      if (activeRequestRef.current === nextController && !nextController.signal.aborted)
        setFeedback('手动步骤已完成，主请求未发送');
    } catch (error) {
      if (activeRequestRef.current === nextController)
        setFeedback(
          nextController.signal.aborted
            ? '手动步骤已取消或超时'
            : error instanceof Error
              ? error.message
              : String(error),
        );
    } finally {
      window.clearTimeout(timeout);
      if (activeRequestRef.current === nextController) {
        flushLogs();
        if (!nextController.signal.aborted)
          saveFlow({ flow: runtime.flow, results: runtime.results });
        activeRequestRef.current = undefined;
        setSending(false);
      }
    }
  };

  /** Sends or cancels the active interface request and executes its workflow.
   * @param None; reads the current request configuration.
   * @returns Completion after the request, cancellation or stream ends.
   */
  const send = async () => {
    if (activeRequestRef.current) {
      activeRequestRef.current.abort();
      return;
    }
    if (pathOverride !== undefined) {
      try {
        new URL(`${requestBaseUrl.replace(/\/+$/u, '')}/${pathOverride.replace(/^\/+/, '')}`);
      } catch {
        setFeedback('请输入有效的请求 Path');
        return;
      }
    }
    if (bodyKind === 'binary' && !binaryFile) {
      setFeedback('请选择要发送的二进制文件');
      return;
    }

    // The previous response stops being the current result the moment a new request starts;
    // the record is cleared up front so an interrupted send cannot revive it.
    if (hasPersistentDebugResponse(sessionKey)) clearPersistentDebugResponse(sessionKey);
    snapshotGenerationRef.current = readPersistentDebugGeneration(sessionKey);
    restoreJsonTokenRef.current += 1;
    restoreJsonPendingRef.current = false;
    // Invalidating the latest mirror entry synchronously keeps a same-batch unmount from
    // writing the snapshot this send is invalidating back into the persistent record.
    latestWriteRef.current = { ...latestWriteRef.current, cache: undefined };
    authSecretsRef.current = collectAuthSecrets({
      cookies: request.cookies,
      headers: [...request.headers.entries()],
      queryParams: effectiveQuery.map((item) => [item.name, item.value] as const),
      schemes: securitySchemes,
      securityValues,
    });
    errorFromScriptRef.current = false;
    streamSnapshotRef.current = undefined;

    setResponseTab('response');
    previewController.current?.abort();
    setFormattingResponse(false);
    setResponseLimited(false);
    setResponseText('');
    setResponseRawText('');
    setResponseJson(undefined);
    setResponseHeaders([]);
    setResponseMetrics(undefined);
    setResponseError('');
    setSseEvents([]);
    setSseDropped(0);
    setStreaming(false);
    setPostProcessing(false);
    setPostResult(undefined);
    setSending(true);

    const nextController = new AbortController();
    activeRequestRef.current = nextController;
    let timeout = (requestTimerRef.current = window.setTimeout(
      () => nextController.abort(),
      timeoutSeconds * 1000,
    ));

    // Pre-request changes belong to this send only; preserve the editable draft.
    const flowSession = readWorkflowSession(workflowScope);
    const runtime = createWorkflowRuntime(flowSession.flow, flowSession.results);
    let activeBody = body;
    let activeHeaders = [...request.headers].map(([name, value]) => ({
      enabled: true,
      name,
      value,
    }));
    let activeQueryParams = effectiveQuery;
    let activePathParams = pathParams;
    let activeFormFields = formFields;
    let activeUrlEncodedFields = urlEncodedFields;
    let activeCookies = request.cookies;
    let activeSecurityValues = securityValues;
    // Errors raised while a pre or post pipeline executes can quote arbitrary script output.
    let pipelinePhase: 'post-response' | 'pre-request' | undefined;

    try {
      if (preRequestConfig.steps.some((step) => step.enabled)) {
        pipelinePhase = 'pre-request';
        const pipelineRes = await executePreRequestPipeline(preRequestConfig, {
          apiBase: getApiBase(),
          body: activeBody,
          bodyKind,
          pathParams: activePathParams,
          formFields: activeFormFields,
          urlEncodedFields: activeUrlEncodedFields,
          cookies: activeCookies,
          runtime,
          securityValues,
          securityKeys: securitySchemes.map((item) => item.key),
          securitySchemes: document.components?.securitySchemes,
          files: [
            ...(binaryFile ? [{ name: binaryFile.name, file: binaryFile }] : []),
            ...formFiles
              .filter((item) => formFileEnabled[item.name] !== false)
              .map((item) => ({ name: item.name, file: item.file })),
          ],
          headers: activeHeaders,
          onLog: (entry) => {
            if (activeRequestRef.current === nextController) appendLog(entry);
          },
          origin: window.location.origin,
          queryParams: activeQueryParams,
          requestPrefix: requestPrefix || '',
          sendBrowserCredentials,
          signal: nextController.signal,
          setBody: (b) => {
            activeBody = b;
          },
          setHeaders: (h) => {
            const next = h;
            activeHeaders = next;
          },
          setQueryParams: (q) => {
            const next = q;
            activeQueryParams = next;
          },
        });
        if (activeRequestRef.current !== nextController || nextController.signal.aborted) return;
        activeBody = pipelineRes.body;
        activeHeaders = pipelineRes.headers;
        activeQueryParams = pipelineRes.queryParams;
        activePathParams = pipelineRes.pathParams;
        activeFormFields = pipelineRes.formFields;
        activeUrlEncodedFields = pipelineRes.urlEncodedFields;
        activeCookies = pipelineRes.cookies;
        activeSecurityValues = pipelineRes.securityValues ?? securityValues;
        pipelinePhase = undefined;
      }

      if (bodyKind === 'json') {
        try {
          JSON.parse(activeBody);
        } catch {
          throw new Error('JSON 格式有误，请检查前置处理和请求内容');
        }
      }
      if (bodyKind === 'xml') formatPlaygroundXml(activeBody);
      const activePath =
        pathOverride === undefined ? operation.path : `/${pathOverride.replace(/^\/+/, '')}`;
      if (/\{[^{}]+\}/u.test(applyPathParameters(activePath, activePathParams)))
        throw new Error('请填写路径参数或通过前置处理设置路径参数');
      // Defaults and user overrides were resolved before the pipeline; explicit step writes win.
      const actualRequest = buildDebugRequest({
        apiBase: getApiBase(),
        binaryFile,
        bodyKind,
        bodyText: activeBody,
        contentType,
        cookies: activeCookies,
        excludedParameters: excludedParameters.filter((item) => {
          const active =
            item.in === 'header'
              ? activeHeaders
              : item.in === 'query'
                ? activeQueryParams
                : activeCookies;
          return !active.some(
            (parameter) =>
              parameter.enabled &&
              parameterKey(item.in, parameter.name) === parameterKey(item.in, item.name),
          );
        }),
        formFields: activeFormFields,
        formFiles: formFiles.filter((item) => formFileEnabled[item.name] !== false),
        headers: activeHeaders,
        method: operation.method,
        origin: window.location.origin,
        path: activePath,
        pathParams: activePathParams,
        queryParams: activeQueryParams,
        requestPrefix,
        urlEncodedFields: activeUrlEncodedFields,
      });
      if (!applyCookies(actualRequest)) return;

      const preparationStarted = performance.now();
      const snapshot = createSnapshot(actualRequest);
      const preparation = performance.now() - preparationStarted;
      // The final wire request can carry credentials scripts injected or schemes applied;
      // redaction covers the union of the input-side and the final-request secrets.
      authSecretsRef.current = mergeAuthSecrets(
        authSecretsRef.current,
        collectAuthSecrets({
          cookies: actualRequest.cookies,
          headers: [...actualRequest.headers.entries()],
          queryParams: [...actualRequest.url.searchParams.entries()],
          schemes: securitySchemes,
          securityValues: activeSecurityValues,
        }),
      );
      setSentRequest(snapshot);

      const startedAt = performance.now();
      const fetchResponse = await fetch(actualRequest.url, {
        body: actualRequest.body,
        credentials: sendBrowserCredentials ? 'include' : 'omit',
        headers: actualRequest.headers,
        method: actualRequest.method,
        signal: nextController.signal,
      });
      if (activeRequestRef.current !== nextController) return;
      const receivedHeaders = [...fetchResponse.headers.entries()];
      const responseContentType = fetchResponse.headers.get('content-type') || '';
      const requestHeaderText = [...actualRequest.headers.entries()]
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('');
      const responseHeaderText = receivedHeaders
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('');
      setResponseHeaders(receivedHeaders);
      const baseMetrics = {
        contentType: responseContentType,
        duration: performance.now() - startedAt,
        preparation,
        requestBodySize: measureRequestBody(actualRequest),
        requestHeaderSize: measureText(requestHeaderText),
        responseBodySize: 0,
        responseHeaderSize: measureText(responseHeaderText),
        status: fetchResponse.status,
        statusText: fetchResponse.statusText,
      };

      const logTime =
        new Date().toTimeString().split(' ')[0] +
        '.' +
        String(new Date().getMilliseconds()).padStart(3, '0');
      appendLog({
        category: 'NET',
        content: `${actualRequest.method} ${actualRequest.url.pathname}${actualRequest.url.search} (${fetchResponse.status} ${fetchResponse.statusText}, ${Math.round(performance.now() - startedAt)}ms)`,
        phase: 'net',
        time: logTime,
      });

      let workflowResponseText = '';
      let workflowResponseJson: unknown;
      if (responseContentType.toLowerCase().startsWith('text/event-stream')) {
        window.clearTimeout(timeout);
        setStreaming(true);
        setResponseMetrics(baseMetrics);
        const buffer = new SseBuffer();
        let publishTimer: number | undefined;
        /** Publishes bounded stream history outside React state updater functions.
         * @param None; reads only the current request's buffer.
         * @returns Nothing; skips stale requests and unmounted pages.
         */
        const publish = () => {
          window.clearTimeout(publishTimer);
          publishTimer = undefined;
          if (activeRequestRef.current !== nextController) return;
          const snapshot = buffer.snapshot();
          setSseEvents(snapshot.events);
          setSseDropped(snapshot.dropped);
          setResponseRawText(snapshot.raw);
          setResponseMetrics({
            ...baseMetrics,
            duration: performance.now() - startedAt,
            responseBodySize: snapshot.bytes,
          });
        };
        // The unmount persist reads events through this provider so nothing unpublished is lost.
        streamSnapshotRef.current = () => {
          const snapshot = buffer.snapshot();
          return { dropped: snapshot.dropped, events: snapshot.events, raw: snapshot.raw };
        };
        try {
          await consumeSseStream(fetchResponse, (event) => {
            if (activeRequestRef.current !== nextController) return;
            buffer.append(event);
            if (publishTimer === undefined) publishTimer = window.setTimeout(publish, 100);
          });
        } finally {
          publish();
        }
        if (activeRequestRef.current !== nextController) return;
        setStreaming(false);
        setResponseMetrics((current) =>
          current
            ? {
                ...current,
                duration: performance.now() - startedAt,
                timing: getResourceTiming(actualRequest.url.toString()),
              }
            : current,
        );
        workflowResponseText = buffer.snapshot().raw;
        // Streaming is unbounded, but post-response operations still use the configured timeout.
        window.clearTimeout(timeout);
        timeout = requestTimerRef.current = window.setTimeout(
          () => nextController.abort(),
          timeoutSeconds * 1000,
        );
      } else {
        const parsed = await parseDebugResponse(fetchResponse, nextController.signal);
        if (activeRequestRef.current !== nextController) return;
        const limited = parsed.size > largeResponseBytes && parsed.kind !== 'binary';
        setResponseLimited(limited);
        if (parsed.kind === 'binary' && parsed.data instanceof Blob) {
          downloadBlob(parsed.data, getDownloadFileName(fetchResponse));
          setResponseText(`检测到二进制响应，已下载文件（${formatBytes(parsed.size)}）`);
        } else if (parsed.kind !== 'json' && typeof parsed.data === 'string') {
          setResponseText(
            limited
              ? truncateResponsePreview(parsed.data)
              : formatResponseSource(parsed.data, parsed.kind),
          );
        } else {
          setResponseJson(parsed.data);
          setResponseText(
            limited
              ? truncateResponsePreview(parsed.rawText ?? '')
              : (toPrettyJson(parsed.data) ?? ''),
          );
        }
        setResponseRawText(parsed.rawText ?? '');
        setResponseMetrics({
          ...baseMetrics,
          duration: performance.now() - startedAt,
          responseBodySize: parsed.size,
          timing: getResourceTiming(actualRequest.url.toString()),
        });

        workflowResponseText = parsed.rawText ?? '';
        workflowResponseJson = parsed.data;
      }

      if (hasAutomaticWorkflowSteps(postResponseConfig)) {
        setPostProcessing(true);
        pipelinePhase = 'post-response';
        const result = await executePostResponsePipeline(postResponseConfig, {
          runtime,
          body: activeBody,
          bodyKind,
          headers: [...actualRequest.headers].map(([name, value]) => ({
            enabled: true,
            name,
            value,
          })),
          queryParams: activeQueryParams,
          pathParams: activePathParams,
          formFields: activeFormFields,
          urlEncodedFields: activeUrlEncodedFields,
          cookies: activeCookies,
          securityKeys: securitySchemes.map((item) => item.key),
          securitySchemes: document.components?.securitySchemes,
          apiBase: getApiBase(),
          origin: window.location.origin,
          requestPrefix,
          sendBrowserCredentials,
          onLog: (entry) => {
            if (activeRequestRef.current === nextController) appendLog(entry);
          },
          onSecurityValuesChange: (values) => {
            if (activeRequestRef.current === nextController && !nextController.signal.aborted)
              onSecurityValuesChange(values);
          },
          response: {
            headers: Object.fromEntries(receivedHeaders),
            json: workflowResponseJson,
            status: fetchResponse.status,
            text: workflowResponseText,
          },
          securityValues: activeSecurityValues,
          signal: nextController.signal,
        });
        pipelinePhase = undefined;
        if (activeRequestRef.current !== nextController) return;
        setPostResult(result);
        setPostProcessing(false);
      }
    } catch (error) {
      if (activeRequestRef.current !== nextController) return;
      errorFromScriptRef.current = pipelinePhase !== undefined;
      const message = nextController.signal.aborted
        ? `请求已取消或超过 ${timeoutSeconds} 秒超时`
        : error instanceof Error
          ? error.message
          : '请求失败';
      setResponseError(message);
      setFeedback(message);
    } finally {
      window.clearTimeout(timeout);
      if (activeRequestRef.current === nextController) {
        flushLogs();
        if (!nextController.signal.aborted)
          saveFlow({ flow: runtime.flow, results: flowSession.results });
        setStreaming(false);
        setPostProcessing(false);
        setSending(false);
        activeRequestRef.current = undefined;
      }
    }
  };

  useEffect(() => {
    /**
     * Sends or cancels through the shared keyboard shortcut outside settings.
     *
     * @param event Document keyboard event.
     * @returns Nothing after forwarding the command.
     */
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !settingsOpen) {
        event.preventDefault();
        void send();
      }
    };
    globalThis.document.addEventListener('keydown', shortcut);
    return () => globalThis.document.removeEventListener('keydown', shortcut);
  });

  /** Cancels any active request and restores the untouched panel state.
   * @param None; aborts in-flight work so stale callbacks can no longer write results or cache.
   * @returns Nothing; the mirroring effect records the empty result afterwards.
   */
  const resetResponse = () => {
    window.clearTimeout(requestTimerRef.current);
    activeRequestRef.current?.abort();
    activeRequestRef.current = undefined;
    if (debugCacheEnabled && hasPersistentDebugResponse(sessionKey))
      clearPersistentDebugResponse(sessionKey);
    restoreJsonTokenRef.current += 1;
    restoreJsonPendingRef.current = false;
    // Same-batch invalidation mirrors send(): an unmount right after resetting must not
    // resurrect the cleared snapshot through the stale latest-write entry.
    latestWriteRef.current = { ...latestWriteRef.current, cache: undefined };
    authSecretsRef.current = { hasShortCredentials: false, redactable: [] };
    errorFromScriptRef.current = false;
    streamSnapshotRef.current = undefined;
    setSending(false);
    setStreaming(false);
    setPostProcessing(false);
    setPostResult(undefined);
    setFormattingResponse(false);
    setResponseText('');
    setResponseRawText('');
    setResponseJson(undefined);
    setResponseMetrics(undefined);
    setResponseHeaders([]);
    setResponseError('');
    setResponseLimited(false);
    setSseEvents([]);
    setSseDropped(0);
    setSentRequest(undefined);
  };

  return {
    send,
    runManualStep,
    saveFlow,
    downloadBlob,
    resetResponse,
    responseText,
    responseRawText,
    responseJson,
    responseLimited,
    formattingResponse,
    responseHeaders,
    responseMetrics,
    responseError,
    sseEvents,
    sseDropped,
    sending,
    streaming,
    postProcessing,
    postResult,
    sentRequest,
    setResponseText,
    setFormattingResponse,
    previewController,
  };
}
