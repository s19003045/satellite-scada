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
};
