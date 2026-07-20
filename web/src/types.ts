/** 後端 /api/catalog 回傳的單筆衛星紀錄：OMM 軌道根數 + 本平台的分類標籤。 */
export interface SatelliteRecord {
  OBJECT_NAME: string;
  OBJECT_ID: string;
  EPOCH: string;
  MEAN_MOTION: number;
  ECCENTRICITY: number;
  INCLINATION: number;
  RA_OF_ASC_NODE: number;
  ARG_OF_PERICENTER: number;
  MEAN_ANOMALY: number;
  EPHEMERIS_TYPE: number;
  CLASSIFICATION_TYPE: string;
  NORAD_CAT_ID: number;
  ELEMENT_SET_NO: number;
  REV_AT_EPOCH: number;
  BSTAR: number;
  MEAN_MOTION_DOT: number;
  MEAN_MOTION_DDOT: number;
  constellation: string | null;
  objectType: 'payload' | 'rocket-body' | 'debris' | 'unknown';
  regime: 'LEO' | 'MEO' | 'GEO' | 'HEO' | 'unknown';
  // --- 以下來自 SATCAT，GP 根數本身不含這些身分資料 ---
  /** 擁有者代碼，如 US、PRC、ESA。 */
  owner: string | null;
  launchDate: string | null;
  launchSite: string | null;
  /** 雷達截面積，平方公尺。SATCAT 對多數物件並未公開此值。 */
  rcs: number | null;
  /** 所屬的碎片雲，非碎片為 null。 */
  debrisCloud: string | null;
  /**
   * 與其他物件共用同一組軌道根數時的群組編號，獨立物件為 null。
   * 太空站艙段與停靠其上的太空船屬於此類 —— 它們是同一個結構。
   */
  coLocationGroup: number | null;
}

export interface CatalogSnapshot {
  generatedAt: string;
  epochSource: string;
  source: string;
  count: number;
  rejected: number;
  /** 成功取得 SATCAT 詮釋資料的物件數。 */
  enriched: number;
  counts: Record<string, number>;
  regimeCounts: Record<string, number>;
  typeCounts: Record<string, number>;
  ownerCounts: Record<string, number>;
  cloudCounts: Record<string, number>;
  /** 因與既有物件重複而略過的筆數。 */
  duplicates: number;
  /** 共用同一組根數的物件群組數（太空站複合體等）。 */
  coLocatedGroups: number;
  coLocatedObjects: number;
  satellites: SatelliteRecord[];
}

export interface ConstellationMeta {
  key: string;
  label: string;
  color: string;
  priority: number;
}

export interface CatalogMeta {
  constellations: ConstellationMeta[];
  regimes: Record<string, { label: string; color: string }>;
  objectTypes: Record<string, { label: string; color: string }>;
  /** 擁有者代碼到中文名稱；未收錄的代碼會原樣顯示。 */
  owners: Record<string, string>;
  launchSites: Record<string, string>;
  /** 主要軌道碎片雲，附產生事件的說明。 */
  debrisClouds: Array<{ key: string; label: string; color: string; event: string }>;
}

/** 地面站（觀測點）。用於視線角、過境預報與可見性判定。 */
export interface GroundStation {
  id: string;
  name: string;
  latitude: number; // 度
  longitude: number; // 度
  height: number; // 公尺
  minElevation: number; // 度，低於此仰角視為不可用
}

export interface PassPrediction {
  start: number;
  end: number;
  culmination: number;
  maxElevation: number;
  startAzimuth: number;
  endAzimuth: number;
  durationSeconds: number;
  /**
   * 是否為肉眼可見過境。
   * 幾何過境只代表能用無線電追蹤；肉眼可見還需要衛星受照且觀測地夠暗。
   */
  visual: boolean;
  /** 可見區間的起訖時刻，僅在 visual 為真時有值。 */
  visualStart: number | null;
  visualEnd: number | null;
  /** 不可見時的原因：衛星在地影中，或觀測地天還亮著。 */
  reason: 'visible' | 'satellite-eclipsed' | 'observer-daylight';
}

/**
 * 幾何接近篩查結果。
 *
 * 這是純幾何的軌道擁擠度指標，不是接近事件評估。真正的評估需要協方差
 * 資料才能算出碰撞機率，公開目錄並不提供。
 */
export interface ConjunctionReport {
  thresholdKm: number;
  /** 此刻距離低於門檻的物件對總數。 */
  total: number;
  /** 因共用根數而被排除的同體物件配對數（太空站艙段、停靠中的太空船）。 */
  excludedCoLocated: number;
  computeMs: number;
  closest: Array<{ a: number; b: number; distanceKm: number }>;
}

/** 選定衛星的即時單目標細節，不需要對全目錄計算。 */
export interface SatelliteDetail {
  index: number;
  dopplerFactor: number;
  /** 頻移量，kHz。正值代表接近中（頻率升高）。 */
  dopplerShiftKHz: number;
  frequencyMHz: number;
  /** 徑向速度，公里/秒。正值代表遠離觀測站。 */
  rangeRateKmS: number;
  speedKmS: number;
  shadowFraction: number;
}

/** Worker 每輪傳播回傳的結果，位置為 ECF 公尺，與 Cesium 的固定框架直接對應。 */
export interface PropagationFrame {
  timeMs: number;
  /** 長度 = count * 3，[x0,y0,z0, x1,y1,z1, ...]，單位公尺。 */
  positions: Float32Array;
  /** 長度 = count，海拔高度（公里）。 */
  altitudes: Float32Array;
  /** 長度 = count，1 = 本輪解算成功。SGP4 對老舊根數可能發散。 */
  valid: Uint8Array;
  count: number;
  /** 本輪 WASM 傳播耗時，顯示在效能面板。 */
  computeMs: number;
}
