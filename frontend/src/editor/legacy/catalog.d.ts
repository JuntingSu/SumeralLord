export interface CatalogParam {
  key: string;
  type: string;
  label: string;
  def?: string;
  any?: boolean;
  unchanged?: boolean;
  auto?: boolean;
  flipped?: boolean;
  patch?: boolean;
  spawn?: boolean;
  min?: number;
  max?: number;
  maxLen?: number;
  values?: number[];
  placeholder?: string;
}

export interface CatalogNode {
  op: string;
  kind?: 'condition' | 'effect';
  label: string;
  text?: string;
  group?: boolean;
  single?: boolean;
  /** if 组件：then/else 子列表的组件类型 */
  branches?: { then: 'condition' | 'effect'; else: 'condition' | 'effect' };
  params?: CatalogParam[];
}

export const CATALOG: Record<'condition' | 'effect', CatalogNode[]>;
export const FREE_VALUE_OPTIONS: ReadonlyArray<{ mode: string; label: string }>;
export function P(
  key: string,
  type: string,
  label: string,
  opts?: Partial<CatalogParam>,
): CatalogParam;

export function defOf(kind: 'condition' | 'effect', op: string): CatalogNode | null;
export function defOfOp(op: string): CatalogNode | null;
