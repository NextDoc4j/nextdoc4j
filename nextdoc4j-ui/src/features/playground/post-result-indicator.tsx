import {
  IconAlertTriangle,
  IconCheck,
  IconMinus,
  IconPlayerStop,
  IconPointFilled,
  IconX,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Tooltip } from '../../components/tooltip';
import type { PostResponseResult } from './pre-post-types';

interface PostResultIndicatorProps {
  hasAutomaticSteps: boolean;
  postProcessing: boolean;
  postResult: PostResponseResult | undefined;
}

const statusTitles: Record<PostResponseResult['status'], string> = {
  passed: '校验符合预期',
  mismatch: '校验不符合预期',
  error: '后置执行异常',
  completed: '后置处理完成',
  skipped: '后置步骤已跳过',
  cancelled: '后置处理已取消',
};

/** Builds the short spoken description attached to the console option.
 * @param title Visible conclusion.
 * @param result Latest main-request post result.
 * @returns Conclusion plus the first reason, without full values or logs.
 */
const buildAriaLabel = (title: string, result: PostResponseResult): string => {
  const issue = result.issue;
  if (!issue) return title;
  const expected = issue.expected !== undefined ? `，预期 ${issue.expected}` : '';
  const actual = issue.actual !== undefined ? `，实际 ${issue.actual}` : '';
  const reason =
    issue.expected !== undefined || issue.actual !== undefined
      ? `${expected}${actual}`
      : `：${issue.message}`;
  return `${title}：${issue.stepName}${reason}`;
};

/** Explains one issue with bounded values only.
 * @param issue First mismatch or execution error.
 * @returns Step name, comparison values and any remaining message.
 */
const IssueDetails = ({ issue }: { issue: NonNullable<PostResponseResult['issue']> }) => (
  <>
    <span className="playground-post-result-tooltip__step">{issue.stepName}</span>
    {issue.expected !== undefined && (
      <span className="playground-post-result-tooltip__row">
        <span>预期</span>
        <b>{issue.expected}</b>
      </span>
    )}
    {issue.actual !== undefined && (
      <span className="playground-post-result-tooltip__row">
        <span>实际</span>
        <b>{issue.actual}</b>
      </span>
    )}
    {issue.expected === undefined && issue.actual === undefined && (
      <span className="playground-post-result-tooltip__message">{issue.message}</span>
    )}
  </>
);

/** Renders the compact post-processing conclusion beside the console tab label.
 * @param props Automatic-step availability, running state and latest main-request result.
 * @returns A fixed-size icon with an accessible conclusion, or nothing when no automatic steps exist.
 */
export function PostResultIndicator({
  hasAutomaticSteps,
  postProcessing,
  postResult,
}: PostResultIndicatorProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = hasAutomaticSteps && (postProcessing || Boolean(postResult));
  const status = postResult?.status;
  const title = postProcessing ? '后置处理中' : status ? statusTitles[status] : '';

  // The icon lives inside the console tab button, so focus and Escape are observed on that button.
  useEffect(() => {
    const button = anchorRef.current?.closest('button');
    if (!button) {
      setHovered(false);
      setFocused(false);
      return;
    }
    setFocused(document.activeElement === button);
    setDismissed(false);
    const focus = () => {
      setFocused(true);
      setDismissed(false);
    };
    const blur = (event: FocusEvent) => {
      if (!button.contains(event.relatedTarget as Node | null)) setFocused(false);
    };
    const dismiss = () => setDismissed(true);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDismissed(true);
    };
    button.addEventListener('focus', focus);
    button.addEventListener('blur', blur);
    button.addEventListener('keydown', escape);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      button.removeEventListener('focus', focus);
      button.removeEventListener('blur', blur);
      button.removeEventListener('keydown', escape);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [visible]);

  if (!visible || !title) return null;

  let icon: ReactNode;
  let content: ReactNode;
  if (postProcessing) {
    icon = <span aria-hidden="true" className="playground-post-result__spinner" />;
    content = null;
  } else if (postResult) {
    const { issue, otherIssueCount, passedChecks, skippedSteps, cancelled } = postResult;
    if (postResult.status === 'mismatch' || postResult.status === 'error') {
      icon =
        postResult.status === 'mismatch' ? (
          <IconAlertTriangle aria-hidden="true" size={16} stroke={2} />
        ) : (
          <IconX aria-hidden="true" size={16} stroke={2} />
        );
      content = (
        <>
          {issue && <IssueDetails issue={issue} />}
          {otherIssueCount ? <span>另有 {otherIssueCount} 项不符或异常</span> : null}
          {cancelled && <span>本次执行已取消</span>}
          {skippedSteps ? <span>已跳过 {skippedSteps} 个条件不满足的步骤</span> : null}
        </>
      );
    } else if (postResult.status === 'passed') {
      icon = <IconCheck aria-hidden="true" size={16} stroke={2} />;
      content = (
        <>
          <span>已执行的 {passedChecks ?? 0} 项校验均符合预期</span>
          {skippedSteps ? <span>已跳过 {skippedSteps} 个条件不满足的步骤</span> : null}
        </>
      );
    } else if (postResult.status === 'completed') {
      icon = <IconPointFilled aria-hidden="true" size={12} />;
      content = (
        <>
          <span>本次未执行校验</span>
          {skippedSteps ? <span>已跳过 {skippedSteps} 个条件不满足的步骤</span> : null}
        </>
      );
    } else if (postResult.status === 'skipped') {
      icon = <IconMinus aria-hidden="true" size={16} stroke={2} />;
      content = (
        <span>
          所有自动步骤均因条件不满足而跳过
          {skippedSteps ? `（${skippedSteps} 个）` : ''}
        </span>
      );
    } else {
      icon = <IconPlayerStop aria-hidden="true" size={16} stroke={1.8} />;
      content = (
        <>
          <span>已收到的响应仍保留</span>
          {skippedSteps ? <span>取消前已跳过 {skippedSteps} 个步骤</span> : null}
        </>
      );
    }
  } else {
    return null;
  }

  return (
    <Tooltip
      content={
        <span className="playground-post-result-tooltip__content">
          <strong className="playground-post-result-tooltip__title">{title}</strong>
          {content}
        </span>
      }
      open={(hovered || focused) && !dismissed}
      placement="bottom"
      tooltipClassName="playground-post-result-tooltip"
    >
      <span
        aria-label={postResult ? buildAriaLabel(title, postResult) : title}
        onMouseEnter={() => {
          setHovered(true);
          setDismissed(false);
        }}
        onMouseLeave={() => setHovered(false)}
        className={`playground-post-result ${postProcessing ? 'is-pending' : `is-${status}`}`}
        ref={anchorRef}
        role="img"
      >
        {icon}
      </span>
    </Tooltip>
  );
}
