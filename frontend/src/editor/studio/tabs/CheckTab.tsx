// 右栏「检查」页签：错误 / 警告列表。
import type { MapFileData } from '@dl/shared';
import type { MapIssue } from '../../core/validate';
import { Icon } from '../../trigger/macro-editor/Icon';
import { EmptyState } from '../ui';

export function CheckTab({ map, issues }: { map: MapFileData | null; issues: MapIssue[] }) {
  if (!map) return null;
  const errors = issues.filter((issue) => issue.level === 'error');
  const warnings = issues.filter((issue) => issue.level === 'warn');

  return (
    <div className="nle-tab-page">
      <div className="nle-check-summary">
        <div className={`nle-check-stat${errors.length ? ' is-error' : ' is-ok'}`}>
          <Icon name={errors.length ? 'warn' : 'check'} size={15} />
          <b className="mono">{errors.length}</b>
          <span>错误</span>
        </div>
        <div className={`nle-check-stat${warnings.length ? ' is-warn' : ' is-ok'}`}>
          <Icon name={warnings.length ? 'warn' : 'check'} size={15} />
          <b className="mono">{warnings.length}</b>
          <span>警告</span>
        </div>
      </div>

      {issues.length === 0 ? (
        <EmptyState
          icon={<Icon name="check" size={22} />}
          title="校验通过"
          text="当前地图结构、地块与触发器引用都没有发现问题。"
        />
      ) : (
        <>
          {errors.length > 0 ? (
            <section className="nle-sec">
              <div className="nle-sec-head">
                <span className="cn">错误</span>
                <span className="line" />
                <span className="panel-count bad">{errors.length}</span>
              </div>
              <div className="nle-issue-list">
                {errors.map((issue, index) => (
                  <div className="nle-issue error" key={`e-${index}`}>
                    <Icon name="warn" size={13} />
                    <span>{issue.text}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
          {warnings.length > 0 ? (
            <section className="nle-sec">
              <div className="nle-sec-head">
                <span className="cn">警告</span>
                <span className="line" />
                <span className="panel-count">{warnings.length}</span>
              </div>
              <div className="nle-issue-list">
                {warnings.map((issue, index) => (
                  <div className="nle-issue warn" key={`w-${index}`}>
                    <Icon name="info" size={13} />
                    <span>{issue.text}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      <p className="field-hint nle-check-note">
        保存为作品和进入 PVE 前必须清零错误；警告不阻止保存，但会在游玩时体现。
      </p>
    </div>
  );
}
