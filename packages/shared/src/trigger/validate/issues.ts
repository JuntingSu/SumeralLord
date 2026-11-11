// 校验 issue 工具：路径拼接与聚合。
import type { ValidationIssue, ValidationSeverity, ValidationSource } from '../model.js';

export function issue(
  code: string,
  message: string,
  path?: string,
  source: ValidationSource = 'instance',
  severity: ValidationSeverity = 'error',
): ValidationIssue {
  return { code, message, path, severity, source };
}

export function joinPath(prefix: string, key: string | number): string {
  return prefix ? `${prefix}.${String(key)}` : String(key);
}

export function withPathPrefix(issues: readonly ValidationIssue[], prefix: string): ValidationIssue[] {
  return issues.map((item) => ({
    ...item,
    path: item.path ? joinPath(prefix, item.path) : prefix,
  }));
}

export function hasErrors(issues: readonly ValidationIssue[]): boolean {
  return issues.some((item) => item.severity === 'error');
}

export function formatIssues(issues: readonly ValidationIssue[]): string {
  return issues
    .map((item) => `${item.severity} ${item.path ?? '-'}: ${item.message} (${item.code})`)
    .join('\n');
}
