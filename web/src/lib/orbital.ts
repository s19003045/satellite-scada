import type { SatelliteRecord } from '../types';

/** 地球重力常數 μ，公里³/秒²（WGS84）。 */
const MU = 398_600.4418;
/** 地球赤道半徑，公里（WGS84）。 */
export const EARTH_RADIUS_KM = 6378.137;

export interface DerivedElements {
  /** 軌道週期，分鐘 */
  periodMinutes: number;
  /** 半長軸，公里（地心距，非高度） */
  semiMajorAxisKm: number;
  /** 遠地點高度，公里 */
  apogeeKm: number;
  /** 近地點高度，公里 */
  perigeeKm: number;
  /** 平均軌道速度，公里/秒 */
  meanVelocityKmS: number;
  /** 根數年齡，天。SGP4 精度隨根數老化而下降。 */
  epochAgeDays: number;
}

/**
 * 由 OMM 平均根數推導常用的工程數值。
 *
 * 這些量在目錄中沒有直接欄位，但操作人員判讀衛星時幾乎都要看，
 * 而且全部可由平均運動與離心率以克卜勒關係算出，不需要傳播。
 */
export function deriveElements(rec: SatelliteRecord, nowMs = Date.now()): DerivedElements {
  const n = rec.MEAN_MOTION; // 圈/日
  const e = rec.ECCENTRICITY;

  const periodMinutes = n > 0 ? 1440 / n : Number.NaN;
  // 平均運動換算成弧度/秒後套用 a = (μ / n²)^(1/3)
  const nRad = (n * 2 * Math.PI) / 86_400;
  const semiMajorAxisKm = nRad > 0 ? Math.cbrt(MU / (nRad * nRad)) : Number.NaN;

  const apogeeKm = semiMajorAxisKm * (1 + e) - EARTH_RADIUS_KM;
  const perigeeKm = semiMajorAxisKm * (1 - e) - EARTH_RADIUS_KM;
  const meanVelocityKmS = Math.sqrt(MU / semiMajorAxisKm);

  const epochMs = Date.parse(rec.EPOCH.endsWith('Z') ? rec.EPOCH : `${rec.EPOCH}Z`);
  const epochAgeDays = (nowMs - epochMs) / 86_400_000;

  return {
    periodMinutes,
    semiMajorAxisKm,
    apogeeKm,
    perigeeKm,
    meanVelocityKmS,
    epochAgeDays,
  };
}

export type AlertLevel = 'critical' | 'warning' | 'info';

export interface Alert {
  noradId: number;
  name: string;
  level: AlertLevel;
  code: string;
  message: string;
  value: number;
}

/**
 * 由軌道根數評估風險狀態。
 *
 * 這裡刻意只用根數本身就能判斷的條件 —— 不需要外部資料源，
 * 也不會宣稱做了真正的接近分析（conjunction screening），那需要完整的協方差資料。
 */
export function evaluateAlerts(
  records: SatelliteRecord[],
  nowMs: number,
  limit = 60,
): Alert[] {
  const alerts: Alert[] = [];

  for (const rec of records) {
    const d = deriveElements(rec, nowMs);
    const name = rec.OBJECT_NAME;

    // 近地點低於 180 km 的物件通常在數天內再入大氣層。
    if (Number.isFinite(d.perigeeKm) && d.perigeeKm < 180 && d.perigeeKm > -100) {
      alerts.push({
        noradId: rec.NORAD_CAT_ID,
        name,
        level: 'critical',
        code: 'REENTRY_IMMINENT',
        message: `近地點僅 ${d.perigeeKm.toFixed(0)} km，再入在即`,
        value: d.perigeeKm,
      });
      continue;
    }

    // 200-300 km 之間仍在軌，但大氣阻力已顯著，屬於衰減觀察名單。
    if (Number.isFinite(d.perigeeKm) && d.perigeeKm >= 180 && d.perigeeKm < 300) {
      alerts.push({
        noradId: rec.NORAD_CAT_ID,
        name,
        level: 'warning',
        code: 'ORBIT_DECAY',
        message: `近地點 ${d.perigeeKm.toFixed(0)} km，軌道持續衰減`,
        value: d.perigeeKm,
      });
      continue;
    }

    // BSTAR 是 SGP4 的阻力項；異常大代表面積質量比高或正快速衰減。
    if (rec.BSTAR > 5e-3) {
      alerts.push({
        noradId: rec.NORAD_CAT_ID,
        name,
        level: 'warning',
        code: 'HIGH_DRAG',
        message: `阻力項 B* = ${rec.BSTAR.toExponential(2)}，衰減率偏高`,
        value: rec.BSTAR,
      });
      continue;
    }

    // 根數超過兩週，SGP4 外推誤差可能到數十公里，位置僅供參考。
    if (d.epochAgeDays > 14) {
      alerts.push({
        noradId: rec.NORAD_CAT_ID,
        name,
        level: 'info',
        code: 'STALE_ELEMENTS',
        message: `根數已 ${d.epochAgeDays.toFixed(1)} 天未更新，位置精度下降`,
        value: d.epochAgeDays,
      });
    }
  }

  const rank: Record<AlertLevel, number> = { critical: 0, warning: 1, info: 2 };
  alerts.sort((a, b) => rank[a.level] - rank[b.level] || a.value - b.value);
  return alerts.slice(0, limit);
}

/** 依高度回推地平線半徑（公里）—— 衛星足跡圓的地表半徑。 */
export function footprintRadiusKm(altitudeKm: number): number {
  if (!(altitudeKm > 0)) return 0;
  // 由地心角 λ = acos(Re / (Re + h)) 得到地表弧長。
  const lambda = Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altitudeKm));
  return EARTH_RADIUS_KM * lambda;
}

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}分 ${String(s).padStart(2, '0')}秒`;
}

export function formatClock(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

/** 方位角轉八方位中文，讓過境資訊一眼可讀。 */
export function azimuthToCompass(deg: number): string {
  const dirs = ['北', '東北', '東', '東南', '南', '西南', '西', '西北'];
  const idx = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
  return dirs[idx];
}
