import type { CommunityWorkListResult, WorkshopFilter, WorkshopSort } from '@dl/shared';
import { api } from './client';

export interface WorkshopListQuery {
  type?: WorkshopFilter;
  search?: string;
  sort?: WorkshopSort;
  page?: number;
  pageSize?: number;
}

function queryString(q: WorkshopListQuery): string {
  const params = new URLSearchParams();
  if (q.type) params.set('type', q.type);
  if (q.search) params.set('search', q.search);
  if (q.sort) params.set('sort', q.sort);
  if (q.page) params.set('page', String(q.page));
  if (q.pageSize) params.set('pageSize', String(q.pageSize));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export function listCommunityWorks(q: WorkshopListQuery = {}): Promise<CommunityWorkListResult> {
  return api<CommunityWorkListResult>(`/api/community/works${queryString(q)}`);
}
