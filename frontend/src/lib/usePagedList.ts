// 画廊共用逻辑：搜索防抖、按列宽自适应每页条数、分页请求与错误态。
// MapGallery 与 AssetGallery 此前各自内联了同一套（逐字相同 76/121 行）。
import { useEffect, useMemo, useRef, useState } from 'react';

/** 列宽 → 列数（>=1000 三列，>=640 两列，否则单列） */
export function columnsForWidth(width: number): number {
  if (width >= 1000) return 3;
  if (width >= 640) return 2;
  return 1;
}

export interface PagedListResult {
  total: number;
  page: number;
  pageSize: number;
}

export interface PagedQuery {
  search: string;
  page: number;
  pageSize: number;
}

export interface UsePagedListOptions<R extends PagedListResult> {
  /** 必须用 useCallback 保持稳定，避免重复请求 */
  fetchPage: (q: PagedQuery) => Promise<R>;
  /** 外部刷新信号（父级数据变化时递增） */
  refreshKey?: number;
  /** 额外触发重新请求的键（如 scope / kind 变化时把 page 重置并重拉） */
  resetKey?: string;
  /** 搜索防抖毫秒，默认 300 */
  debounceMs?: number;
}

export interface UsePagedListResult<R extends PagedListResult> {
  searchInput: string;
  setSearchInput: (value: string) => void;
  page: number;
  setPage: (page: number) => void;
  pageSize: number;
  result: R | null;
  loading: boolean;
  error: string;
  totalPages: number;
  columns: number;
  /** 挂到网格容器上，用于按实际宽度调整每页条数 */
  gridRef: React.RefObject<HTMLDivElement>;
}

export function usePagedList<R extends PagedListResult>({
  fetchPage,
  refreshKey = 0,
  resetKey = '',
  debounceMs = 300,
}: UsePagedListOptions<R>): UsePagedListResult<R> {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [result, setResult] = useState<R | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);

  // 搜索防抖：输入停顿后才真正查询并回到第一页
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, debounceMs);
    return () => clearTimeout(t);
  }, [searchInput, debounceMs]);

  // resetKey 变化（切换 scope / 类型筛选）时回到第一页
  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  // 按网格实际宽度决定每页条数（列数 × 4 行）
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const update = () => {
      const cols = columnsForWidth(el.clientWidth);
      const next = cols * 4;
      setPageSize((prev) => (prev === next ? prev : next));
    };
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetchPage({ search, page, pageSize })
      .then((r) => {
        if (!alive) return;
        setResult(r);
        const pages = Math.max(1, Math.ceil(r.total / r.pageSize));
        if (r.page > pages) setPage(pages);
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof Error ? err.message : '加载失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [fetchPage, search, page, pageSize, refreshKey]);

  const totalPages = useMemo(
    () => Math.max(1, Math.ceil((result?.total ?? 0) / Math.max(1, result?.pageSize ?? pageSize))),
    [result, pageSize],
  );
  const columns = Math.max(1, Math.round(pageSize / 4));

  return {
    searchInput,
    setSearchInput,
    page,
    setPage,
    pageSize,
    result,
    loading,
    error,
    totalPages,
    columns,
    gridRef,
  };
}
