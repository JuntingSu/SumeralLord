// 右下校验：共享宏校验 + 展示文本恰好一次 + 游离符号。
import type { EditorIssue } from '../editor/model/types';
import { Icon } from '../../../components/Icon';
import { issueCounts } from './model/validation';

export function ValidationPanel({
  issues,
  onJump,
}: {
  issues: EditorIssue[];
  onJump: (issue: EditorIssue) => void;
}) {
  const counts = issueCounts(issues);
  return (
    <section className="validation-sec" data-component="ValidationList">
      <div className="sec-bar">
        <span className="t">校验</span>
        <span className="sub">保存前必须没有错误</span>
        <span className="sec-tools">
          {counts.errors > 0 && (
            <span className="panel-count bad">{counts.errors} 错误</span>
          )}
          {counts.warnings > 0 && (
            <span className="panel-count">{counts.warnings} 警告</span>
          )}
          {counts.errors === 0 && counts.warnings === 0 && (
            <span className="panel-count">通过</span>
          )}
        </span>
      </div>
      <div className="validation-body">
        {issues.length === 0 && (
          <div className="issue-ok">
            <Icon name="check" size={13} />
            没有发现问题。检查展示文本是否每个参数恰好一次。
          </div>
        )}
        <div className="issue-list">
          {issues.map((issue, index) => (
            <button
              key={`${issue.code}:${index}:${issue.message}`}
              type="button"
              className={`issue ${issue.severity === 'error' ? 'error' : 'warn'}`}
              data-code={issue.code}
              title="定位问题"
              onClick={() => onJump(issue)}
            >
              <Icon name={issue.severity === 'error' ? 'warn' : 'info'} size={12} />
              <span>
                <span className="it">{issue.message}</span>
                <span className="id">{issue.code}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
