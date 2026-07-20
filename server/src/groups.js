/**
 * 星座與任務分類定義。
 *
 * `celestrakGroup` 有值者，開機時會額外抓取該分組檔以取得精確的 NORAD ID 名冊；
 * 這類分組通常很小（數十到數百顆），抓取成本低而分類最準確。
 *
 * 巨型星座（Starlink / OneWeb / Iridium）改用名稱前綴判斷 —— 它們的分組檔動輒數 MB，
 * 而命名規則穩定，用前綴可省下大量頻寬與 CelesTrak 的配額。
 */
export const CONSTELLATIONS = [
  {
    key: 'stations',
    label: '太空站',
    celestrakGroup: 'stations',
    color: '#ffffff',
    priority: 0,
  },
  {
    key: 'gps',
    label: 'GPS (美國)',
    celestrakGroup: 'gps-ops',
    color: '#4ea1ff',
    priority: 1,
  },
  {
    key: 'glonass',
    label: 'GLONASS (俄羅斯)',
    celestrakGroup: 'glo-ops',
    color: '#ff6b6b',
    priority: 1,
  },
  {
    key: 'galileo',
    label: 'Galileo (歐盟)',
    celestrakGroup: 'galileo',
    color: '#ffd93d',
    priority: 1,
  },
  {
    key: 'beidou',
    label: '北斗 (中國)',
    celestrakGroup: 'beidou',
    color: '#ff9f43',
    priority: 1,
  },
  {
    key: 'weather',
    label: '氣象衛星',
    celestrakGroup: 'weather',
    color: '#54e6c1',
    priority: 2,
  },
  {
    key: 'goes',
    label: 'GOES 靜止氣象',
    celestrakGroup: 'goes',
    color: '#2ee6a8',
    priority: 2,
  },
  {
    key: 'science',
    label: '科學任務',
    celestrakGroup: 'science',
    color: '#c792ea',
    priority: 3,
  },
  {
    key: 'starlink',
    label: 'Starlink',
    namePrefix: 'STARLINK',
    color: '#00d4ff',
    priority: 4,
  },
  {
    key: 'oneweb',
    label: 'OneWeb',
    namePrefix: 'ONEWEB',
    color: '#7c8cff',
    priority: 4,
  },
  {
    key: 'iridium',
    label: 'Iridium',
    namePrefix: 'IRIDIUM',
    color: '#b0ff6b',
    priority: 4,
  },
];

/**
 * 可追蹤的主要軌道碎片雲。
 *
 * CelesTrak 的公開 GP 服務不提供單一的完整目錄查詢（GROUP=full 會被拒絕），
 * 因此無法取得 SATCAT 所列全部一萬兩千餘個在軌碎片。這裡收錄的是它以
 * 專門分組形式提供、且具歷史意義的四大碎片雲 —— 涵蓋人類製造的兩起
 * 最大規模軌道碎片事件。
 */
export const DEBRIS_CLOUDS = [
  {
    key: 'fengyun-1c',
    label: '風雲一號 C 碎片',
    celestrakGroup: 'fengyun-1c-debris',
    color: '#ff6b6b',
    event: '2007 年反衛星試驗，史上單一事件產生最多可追蹤碎片',
  },
  {
    key: 'cosmos-2251',
    label: 'Cosmos 2251 碎片',
    celestrakGroup: 'cosmos-2251-debris',
    color: '#ff9f43',
    event: '2009 年與 Iridium 33 相撞，史上首次衛星在軌相撞',
  },
  {
    key: 'iridium-33',
    label: 'Iridium 33 碎片',
    celestrakGroup: 'iridium-33-debris',
    color: '#ffd93d',
    event: '2009 年與 Cosmos 2251 相撞的另一方',
  },
  {
    key: 'cosmos-1408',
    label: 'Cosmos 1408 碎片',
    celestrakGroup: 'cosmos-1408-debris',
    color: '#c792ea',
    event: '2021 年反衛星試驗，多數碎片已再入',
  },
];

/** 依物件性質分類：酬載 / 火箭本體 / 碎片。CelesTrak 的命名慣例相當一致。 */
export function classifyObjectType(name) {
  const n = (name || '').toUpperCase();
  if (n.includes('DEB') || n.includes('DEBRIS') || n.includes('COOLANT')) return 'debris';
  if (n.includes('R/B') || n.includes('ROCKET BODY') || n.includes('AKM') || n.includes('PKM')) {
    return 'rocket-body';
  }
  return 'payload';
}

/**
 * 由平均運動（圈/日）推導軌道區域。
 * 這是純計算，不需要額外抓取任何資料。
 */
export function classifyRegime(meanMotion, eccentricity) {
  if (!Number.isFinite(meanMotion) || meanMotion <= 0) return 'unknown';
  // 高離心率軌道自成一類（如 Molniya），否則會被週期誤判。
  if (eccentricity > 0.25) return 'HEO';
  if (meanMotion >= 11.25) return 'LEO'; // 週期 < ~128 分鐘
  if (meanMotion >= 1.8) return 'MEO';
  if (meanMotion >= 0.85) return 'GEO'; // 接近一日一圈
  return 'HEO';
}

export const REGIME_META = {
  LEO: { label: '低地球軌道', color: '#00d4ff' },
  MEO: { label: '中地球軌道', color: '#ffd93d' },
  GEO: { label: '地球同步軌道', color: '#ff9f43' },
  HEO: { label: '高橢圓軌道', color: '#ff6b6b' },
  unknown: { label: '未知', color: '#8892a6' },
};

export const OBJECT_TYPE_META = {
  payload: { label: '酬載', color: '#00d4ff' },
  'rocket-body': { label: '火箭本體', color: '#ffa94d' },
  debris: { label: '軌道碎片', color: '#8892a6' },
  unknown: { label: '未分類', color: '#5b6478' },
};

/** SATCAT 的 OBJECT_TYPE 代碼對應到本平台的分類。 */
export const SATCAT_TYPE_MAP = {
  PAY: 'payload',
  'R/B': 'rocket-body',
  DEB: 'debris',
  UNK: 'unknown',
};

/**
 * SATCAT 的擁有者代碼對照。
 *
 * 這裡只列出在軌資產較多、值得單獨呈現的實體；其餘代碼會原樣顯示。
 * 代碼沿用 CelesTrak/SATCAT 的慣例，例如 CIS 指前蘇聯與其後繼國家。
 */
export const OWNER_LABELS = {
  US: '美國',
  CIS: '獨立國協 / 前蘇聯',
  PRC: '中國',
  UK: '英國',
  FR: '法國',
  JPN: '日本',
  IND: '印度',
  ESA: '歐洲太空總署',
  ROC: '中華民國',
  SKOR: '南韓',
  CA: '加拿大',
  GER: '德國',
  IT: '義大利',
  SPN: '西班牙',
  AUS: '澳洲',
  BRAZ: '巴西',
  ISRA: '以色列',
  IRAN: '伊朗',
  NKOR: '北韓',
  ARGN: '阿根廷',
  TURK: '土耳其',
  SAFR: '南非',
  THAI: '泰國',
  INDO: '印尼',
  MALA: '馬來西亞',
  SING: '新加坡',
  VTNM: '越南',
  EUME: '歐洲氣象衛星組織',
  EUTE: 'Eutelsat',
  INTL: '國際組織',
  SES: 'SES',
  ITSO: 'Intelsat',
  GLOB: 'Globalstar',
  ORB: 'ORBCOMM',
  NATO: '北約',
  ISS: '國際太空站夥伴',
  TBD: '待確認',
};

export function ownerLabel(code) {
  return OWNER_LABELS[code] ?? code ?? '未知';
}

/**
 * SATCAT 的發射場地代碼對照。
 * 代碼多沿用美軍測試靶場的舊稱，例如 AFETR 即今日的卡納維爾角。
 */
export const LAUNCH_SITE_LABELS = {
  AFETR: '卡納維爾角（美國）',
  AFWTR: '范登堡（美國）',
  WLPIS: '瓦勒普斯島（美國）',
  KODAK: '科迪亞克（美國）',
  TYMSC: '拜科努爾（哈薩克）',
  PLMSC: '普列謝茨克（俄羅斯）',
  KYMSC: '卡普斯京亞爾（俄羅斯）',
  SVOBO: '斯沃博德內（俄羅斯）',
  VOSTO: '東方港（俄羅斯）',
  FRGUI: '庫魯（法屬圭亞那）',
  TANSC: '種子島（日本）',
  KSCUT: '內之浦（日本）',
  SRILR: '薩迪什·達萬（印度）',
  JSC: '酒泉（中國）',
  TSC: '太原（中國）',
  XSC: '西昌（中國）',
  WSC: '文昌（中國）',
  MHLA: '瑪希亞（紐西蘭）',
  YAVNE: '帕勒馬希姆（以色列）',
  SEMLS: '塞姆南（伊朗）',
  SNMLP: '聖馬可（肯亞外海）',
  SEAL: '海上發射平台',
  ERAS: '東岸空射',
  WRAS: '西岸空射',
  SUBL: '潛艦發射',
  NSC: '安多亞（挪威）',
  SPKII: '斯佩斯波特康沃爾（英國）',
};

export function launchSiteLabel(code) {
  return LAUNCH_SITE_LABELS[code] ?? code ?? '未知';
}
