// 创意工坊：社区地形 / 触发器组合 / 地图的统一列表契约。
// 热度语义：素材 = 引用值（referenceCount），地图 = 点赞数（likes）。
export const WORKSHOP_FILTERS = ['all', 'terrain', 'trigger_combo', 'map'] as const;
export type WorkshopFilter = (typeof WORKSHOP_FILTERS)[number];

export const WORKSHOP_SORTS = ['heat', 'recent', 'oldest', 'title_asc', 'title_desc'] as const;
export type WorkshopSort = (typeof WORKSHOP_SORTS)[number];

export type WorkshopItemType = 'terrain' | 'trigger_combo' | 'map';

export interface CommunityWorkItem {
  type: WorkshopItemType;
  /** 素材 id 或地图 id */
  id: string;
  title: string;
  author: string;
  tags: string[];
  updatedAt: number;
  /** 地形/触发器组合 = referenceCount；地图 = likes */
  heat: number;

  // ---------- 素材字段 ----------
  ownerId?: number;
  version?: number;
  published?: boolean;
  latestPublishedVersion?: number | null;
  referenceCount?: number;
  subscribed?: boolean;
  subscribedVersion?: number | null;
  hasNewerVersion?: boolean;
  iconUrl?: string | null;
  previewUrl?: string | null;

  // ---------- 地图字段 ----------
  likes?: number;
  description?: string;
  playerNum?: number;
  row?: number;
  column?: number;
  hasTriggers?: boolean;
}

export interface CommunityWorkListResult {
  workList: CommunityWorkItem[];
  total: number;
  page: number;
  pageSize: number;
}
