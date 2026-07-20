/// <reference lib="webworker" />
/**
 * 軌道傳播工作執行緒。
 *
 * 全量目錄（約 16,000 顆）每輪 SGP4 傳播在純 JS 下要約 80ms，放在主執行緒必然拖垮算繪；
 * 改用 satellite.js 的 WASM BulkPropagator 後降到約 16ms，再隔離到 Worker，
 * 主執行緒就能全心處理 Cesium 的畫面更新。
 *
 * 位置以 ECF（地球固連框架）公尺回傳，正好對應 Cesium 場景的固定框架，
 * 主執行緒拿到後不需要再做任何座標轉換。
 */
import {
  json2satrec,
  createSingleThreadRuntime,
  BulkPropagator,
  EciBaseCalculator,
  GmstCalculator,
  EcfPositionCalculator,
  GeodeticPositionCalculator,
  SunPositionCalculator,
  ShadowFractionCalculator,
  LookAnglesCalculator,
  propagate,
  gstime,
  eciToGeodetic,
  eciToEcf,
  ecfToLookAngles,
  geodeticToEcf,
  dopplerFactor,
  sunPos,
  shadowFraction,
  jday,
  degreesToRadians,
  radiansToDegrees,
  type SatRec,
} from 'satellite.js';

import type { SatelliteRecord, PassPrediction } from '../types';

type Runtime = Awaited<ReturnType<typeof createSingleThreadRuntime>>;

interface FrameBuffers {
  positions: ArrayBuffer;
  geodetic: ArrayBuffer;
  valid: ArrayBuffer;
  shadow: ArrayBuffer;
  lookAngles: ArrayBuffer;
}

interface StationInput {
  latitude: number;
  longitude: number;
  height: number;
  minElevation: number;
}

type Request =
  | { type: 'init'; satellites: SatelliteRecord[] }
  | { type: 'setStation'; station: StationInput }
  | { type: 'setDetail'; index: number | null; frequencyMHz?: number }
  | { type: 'setConjunctionThreshold'; thresholdKm: number }
  | { type: 'propagate'; seq: number; timeMs: number; recycle?: FrameBuffers }
  | { type: 'orbit'; index: number; timeMs: number; samples?: number }
  | {
      type: 'passes';
      index: number;
      fromMs: number;
      hours: number;
      station: { latitude: number; longitude: number; height: number; minElevation: number };
    };

/**
 * 建立批次傳播器。
 *
 * 這些計算器共用同一次 SGP4 傳播的結果，追加的邊際成本很低：實測全量目錄
 * 從 16.29ms 增加到 17.48ms，換來地影與視線角兩項全新能力。
 *
 * 特意寫成工廠函式，好讓 TypeScript 推導出計算器的具體元組型別 ——
 * BulkPropagator 的 run() 參數與輸出型別都由它決定，若在變數上寫成
 * 泛用型別註記，這些資訊會全部消失。
 */
function createPropagator(rt: Runtime, satRecsCount: number) {
  return new BulkPropagator({
    runtime: rt,
    calculators: [
      new EciBaseCalculator(), // SGP4 本體，其餘計算器的共同依賴
      new GmstCalculator(), // 慣性→固連所需的格林威治恆星時
      new SunPositionCalculator(), // 地影判定的依賴
      new EcfPositionCalculator(), // 算繪用座標
      new GeodeticPositionCalculator(), // 遙測用經緯度與高度
      new ShadowFractionCalculator(), // 0 = 完全受照，1 = 本影
      new LookAnglesCalculator(), // 相對觀測站的方位、仰角與斜距
    ],
    satRecsCount,
    datesCount: 1,
  });
}

type Propagator = ReturnType<typeof createPropagator>;

let runtime: Runtime | null = null;
let propagator: Propagator | null = null;
let satrecs: SatRec[] = [];
/** 與 satrecs 同索引，用於單顆計算時取回原始根數。 */
let count = 0;

/** 重複使用同一個 Date 物件，避免每輪 10 次以上的配置在長時間執行下累積 GC 壓力。 */
const scratchDate = new Date();

/**
 * 目前的觀測站，以弧度儲存。
 *
 * LookAnglesCalculator 需要在每次 run() 時提供觀測者位置，因此 Worker 必須
 * 自行保有這份狀態。預設值只是為了讓第一幀就能執行，主執行緒會立即覆寫。
 */
let observer = {
  latitude: degreesToRadians(25.033),
  longitude: degreesToRadians(121.5654),
  height: 0.01,
};
let observerMinElevation = 10;

/** 一天文單位的公里數，用於把太陽位置從 AU 換算為公里。 */
const AU_KM = 149_597_870.7;

/** 光速，公里/秒。都卜勒因子換算回徑向速度時使用。 */
const LIGHT_KM_S = 299_792.458;

/**
 * 觀測者所在地判定為「夠暗」的太陽仰角上限。
 *
 * 取民用曙暮光的 -6°：太陽低於此高度時天空已足夠暗，肉眼才可能看見
 * 被陽光照射的衛星。這是天文觀測的通用分界，不是隨意取的數字。
 */
const OBSERVER_DARK_ELEVATION_DEG = -6;

/** 衛星視為受照的地影上限。超過一半的日面被遮蔽時亮度已大幅衰減。 */
const SUNLIT_SHADOW_MAX = 0.5;

/** 接近篩查的執行間隔。以模擬時間計，時間加速時會跟著加速。 */
const CONJUNCTION_INTERVAL_MS = 5000;

interface ConjunctionReport {
  thresholdKm: number;
  total: number;
  computeMs: number;
  /** 因共用根數而被排除的同體物件配對數（太空站艙段、停靠中的太空船）。 */
  excludedCoLocated: number;
  closest: Array<{ a: number; b: number; distanceKm: number }>;
}

/**
 * 每個物件的同體群組編號，−1 表示獨立物件。
 * 由目錄提供，用來在篩查時排除同一結構內部的配對。
 */
let coLocationGroup = new Int16Array(0);

/** 接近篩查的距離門檻，公里。設為 0 可停用。 */
let conjunctionThresholdKm = 0;
let lastConjunctionAt = -Infinity;

/** 目前要額外計算細節（都卜勒、徑向速度）的衛星索引。 */
let detailIndex: number | null = null;
/** 都卜勒計算所用的下行頻率，MHz。 */
let detailFrequencyMHz = 437.5;

function post(message: unknown, transfer?: Transferable[]) {
  (self as DedicatedWorkerGlobalScope).postMessage(message, transfer ?? []);
}

/** 觀測者所在地此刻的太陽仰角，單位為度。負值代表太陽在地平線以下。 */
function sunElevationDeg(date: Date): number {
  const { rsun } = sunPos(jday(date));
  const sunEciKm = { x: rsun.x * AU_KM, y: rsun.y * AU_KM, z: rsun.z * AU_KM };
  const ecf = eciToEcf(sunEciKm, gstime(date));
  return radiansToDegrees(ecfToLookAngles(observer, ecf).elevation);
}

/** 衛星此刻被地球遮蔽的比例，0 = 完全受照，1 = 本影。 */
function satelliteShadow(sat: SatRec, date: Date): number {
  const pv = propagate(sat, date);
  if (!pv?.position) return 1;
  return shadowFraction(sunPos(jday(date)).rsun, pv.position);
}

function init(satellites: SatelliteRecord[]) {
  const built: SatRec[] = [];
  const accepted: number[] = [];
  let failed = 0;

  satellites.forEach((rec, i) => {
    try {
      const sat = json2satrec(rec as never);
      // SGP4 初始化失敗的根數（多半是過期太久或數值異常）先剔除，
      // 否則批次傳播會在整批結果裡混入 NaN。
      if (sat.error) {
        failed += 1;
        return;
      }
      built.push(sat);
      accepted.push(i);
    } catch {
      failed += 1;
    }
  });

  satrecs = built;
  count = built.length;

  // 同體群組編號與 satrecs 對齊，供接近篩查排除同一結構內部的配對。
  coLocationGroup = new Int16Array(count);
  accepted.forEach((originalIndex, i) => {
    const group = satellites[originalIndex].coLocationGroup;
    coLocationGroup[i] = group == null ? -1 : group;
  });

  propagator?.dispose();
  propagator = createPropagator(runtime!, count);
  propagator.setSatRecs(satrecs);

  post({ type: 'ready', count, failed, accepted: new Int32Array(accepted) });
}

function propagateFrame(seq: number, timeMs: number, recycle?: FrameBuffers) {
  if (!propagator || count === 0) return;

  const started = performance.now();
  scratchDate.setTime(timeMs);
  propagator.setDates([scratchDate]);
  propagator.run({ lookAngles: { observer } });
  const raw = propagator.getRawOutput();
  const computeMs = performance.now() - started;

  // 主執行緒用完會把緩衝區交還，這裡直接沿用，避免每秒配置數百 KB 造成 GC 抖動。
  const vec3Bytes = count * 3 * 4;
  const scalarBytes = count * 4;
  const reuse = (buf: ArrayBuffer | undefined, bytes: number, len: number) =>
    buf && buf.byteLength === bytes ? new Float32Array(buf) : new Float32Array(len);

  const positions = reuse(recycle?.positions, vec3Bytes, count * 3);
  const geodetic = reuse(recycle?.geodetic, vec3Bytes, count * 3);
  const shadow = reuse(recycle?.shadow, scalarBytes, count);
  const lookAngles = reuse(recycle?.lookAngles, vec3Bytes, count * 3);
  const valid =
    recycle && recycle.valid.byteLength === count
      ? new Uint8Array(recycle.valid)
      : new Uint8Array(count);

  // 這些計算器的輸出型別在泛型推導後會被放寬成聯集，這裡收窄回實際的緊密陣列。
  const ecf = raw.ecfPosition as Float64Array;
  const geo = raw.geodeticPosition as Float64Array;
  const shadowRaw = raw.shadowFraction as Float64Array;
  const lookRaw = raw.lookAngles as Float64Array;

  for (let i = 0; i < count; i += 1) {
    const p = i * 3;
    const x = ecf[p];

    if (!Number.isFinite(x)) {
      // SGP4 對衰減中或根數過舊的物件會發散，標記無效讓主執行緒略過不畫。
      valid[i] = 0;
      positions[p] = 0;
      positions[p + 1] = 0;
      positions[p + 2] = 0;
      geodetic[p] = 0;
      geodetic[p + 1] = 0;
      geodetic[p + 2] = 0;
      shadow[i] = 1;
      lookAngles[p] = 0;
      lookAngles[p + 1] = -90;
      lookAngles[p + 2] = 0;
      continue;
    }

    valid[i] = 1;
    shadow[i] = shadowRaw[i];
    lookAngles[p] = radiansToDegrees(lookRaw[p]); // 方位角
    lookAngles[p + 1] = radiansToDegrees(lookRaw[p + 1]); // 仰角
    lookAngles[p + 2] = lookRaw[p + 2]; // 斜距，公里
    // 公里轉公尺，直接就是 Cesium 的 Cartesian3。
    positions[p] = x * 1000;
    positions[p + 1] = ecf[p + 1] * 1000;
    positions[p + 2] = ecf[p + 2] * 1000;
    // GeodeticPositionCalculator 的原始輸出順序是 [經度, 緯度, 高度]，
    // 與 eciToGeodetic 回傳物件的欄位順序相反。這裡改寫成本平台統一的
    // [緯度, 經度, 高度]，弧度轉角度，高度維持公里。
    geodetic[p] = radiansToDegrees(geo[p + 1]);
    geodetic[p + 1] = radiansToDegrees(geo[p]);
    geodetic[p + 2] = geo[p + 2];
  }

  // 觀測站上空的即時可見數。這在主執行緒要重跑一遍迴圈，在這裡是順手的事。
  let visibleFromStation = 0;
  let sunlitCount = 0;
  for (let i = 0; i < count; i += 1) {
    if (valid[i] !== 1) continue;
    if (lookAngles[i * 3 + 1] >= observerMinElevation) visibleFromStation += 1;
    if (shadow[i] < SUNLIT_SHADOW_MAX) sunlitCount += 1;
  }

  const detail = computeDetail();

  // 接近篩查成本遠高於單幀傳播，而軌道幾何在數秒內不會明顯改變，
  // 因此按固定間隔執行即可，不必每幀都掃。
  let conjunctions: ConjunctionReport | null = null;
  if (conjunctionThresholdKm > 0 && timeMs - lastConjunctionAt >= CONJUNCTION_INTERVAL_MS) {
    lastConjunctionAt = timeMs;
    const t0 = performance.now();
    const { pairs, excludedCoLocated } = screenConjunctions(
      positions,
      valid,
      count,
      conjunctionThresholdKm,
    );
    conjunctions = {
      thresholdKm: conjunctionThresholdKm,
      total: pairs.length,
      excludedCoLocated,
      computeMs: performance.now() - t0,
      closest: pairs.slice(0, 20),
    };
  }

  post(
    {
      type: 'frame',
      seq,
      timeMs,
      count,
      computeMs,
      positions,
      geodetic,
      valid,
      shadow,
      lookAngles,
      visibleFromStation,
      sunlitCount,
      detail,
      observerSunElevation: sunElevationDeg(scratchDate),
      conjunctions,
    },
    [
      positions.buffer,
      geodetic.buffer,
      valid.buffer,
      shadow.buffer,
      lookAngles.buffer,
    ],
  );
}

/**
 * 為選定的單一衛星計算都卜勒與徑向速度。
 *
 * 這些量只有被選中的那一顆需要顯示，沒有理由為全部 16,000 顆都算 ——
 * 批次管線留給真正需要全量的東西（算繪座標、可見性統計），
 * 單一目標的細節在這裡用純 JS 算，成本可以忽略。
 */
function computeDetail() {
  if (detailIndex == null) return null;
  const sat = satrecs[detailIndex];
  if (!sat) return null;

  const pv = propagate(sat, scratchDate);
  if (!pv?.position || !pv?.velocity) return null;

  const g = gstime(scratchDate);
  const posEcf = eciToEcf(pv.position, g);
  const velEcf = eciToEcf(pv.velocity, g);
  const obsEcf = geodeticToEcf(observer);

  // dopplerFactor 定義為 1 − 徑向速度/c，可反推徑向速度。
  const factor = dopplerFactor(obsEcf, posEcf, velEcf);
  const rangeRateKmS = (1 - factor) * LIGHT_KM_S;

  const speedKmS = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);

  return {
    index: detailIndex,
    /** 觀測到的頻率 = 發射頻率 × 這個因子。 */
    dopplerFactor: factor,
    /** 頻移量，kHz。正值代表接近中（頻率升高）。 */
    dopplerShiftKHz: (factor - 1) * detailFrequencyMHz * 1000,
    frequencyMHz: detailFrequencyMHz,
    /** 徑向速度，公里/秒。正值代表遠離觀測站。 */
    rangeRateKmS,
    /** 慣性系下的瞬時速度大小，公里/秒。 */
    speedKmS,
    shadowFraction: shadowFraction(sunPos(jday(scratchDate)).rsun, pv.position),
  };
}

/**
 * 幾何接近篩查：找出此刻彼此距離低於門檻的物件對。
 *
 * 重要界定 —— 這是純幾何的擁擠度指標，不是接近事件評估（conjunction
 * assessment）。真正的評估需要協方差資料才能算出碰撞機率，而公開目錄
 * 並不提供；且 SGP4 對公開根數的位置誤差本身就是公里量級，與這裡的門檻
 * 同一數量級。因此結果只能用來觀察軌道環境有多擁擠，不能據以採取行動。
 *
 * 演算法為均勻空間網格：格邊長等於門檻距離，每個物件只需比對自身與
 * 相鄰 27 格內的物件。全目錄散布在極大的體積中，絕大多數格子是空的，
 * 因此實際比對量遠低於 O(n²)。
 */
function screenConjunctions(
  positions: Float32Array,
  valid: Uint8Array,
  n: number,
  thresholdKm: number,
): { pairs: Array<{ a: number; b: number; distanceKm: number }>; excludedCoLocated: number } {
  const cellSize = thresholdKm * 1000; // 位置以公尺儲存
  const buckets = new Map<number, number[]>();
  const cellOf = new Int32Array(n * 3);

  const hash = (ix: number, iy: number, iz: number) =>
    // 三個大質數的異或雜湊。碰撞只會多做幾次距離計算，不影響正確性。
    (ix * 73856093) ^ (iy * 19349663) ^ (iz * 83492791);

  for (let i = 0; i < n; i += 1) {
    if (valid[i] !== 1) continue;
    const o = i * 3;
    const ix = Math.floor(positions[o] / cellSize);
    const iy = Math.floor(positions[o + 1] / cellSize);
    const iz = Math.floor(positions[o + 2] / cellSize);
    cellOf[o] = ix;
    cellOf[o + 1] = iy;
    cellOf[o + 2] = iz;

    const key = hash(ix, iy, iz);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(i);
    else buckets.set(key, [i]);
  }

  const thresholdM = thresholdKm * 1000;
  const thresholdSq = thresholdM * thresholdM;
  const pairs: Array<{ a: number; b: number; distanceKm: number }> = [];
  let excludedCoLocated = 0;

  for (let i = 0; i < n; i += 1) {
    if (valid[i] !== 1) continue;
    const o = i * 3;
    const ix = cellOf[o];
    const iy = cellOf[o + 1];
    const iz = cellOf[o + 2];
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];

    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = buckets.get(hash(ix + dx, iy + dy, iz + dz));
          if (!bucket) continue;

          for (const j of bucket) {
            // 只取 j > i，每一對自然只會被檢查一次。
            if (j <= i) continue;
            const p = j * 3;
            const ddx = positions[p] - x;
            const ddy = positions[p + 1] - y;
            const ddz = positions[p + 2] - z;
            const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
            if (distSq >= thresholdSq) continue;

            // 太空站艙段與停靠其上的太空船共用同一組根數，彼此距離恆為零。
            // 它們是同一個結構，不是兩個物件在互相接近。
            const groupA = coLocationGroup[i];
            const groupB = coLocationGroup[j];
            if (groupA >= 0 && groupA === groupB) {
              excludedCoLocated += 1;
              continue;
            }

            pairs.push({ a: i, b: j, distanceKm: Math.sqrt(distSq) / 1000 });
          }
        }
      }
    }
  }

  pairs.sort((p, q) => p.distanceKm - q.distanceKm);
  return { pairs, excludedCoLocated };
}

/** 由平均運動推導軌道週期（分鐘）。 */
function periodMinutes(sat: SatRec): number {
  // satrec.no 的單位是弧度/分鐘。
  return (2 * Math.PI) / sat.no;
}

/**
 * 產生選定衛星的軌道環與地面軌跡。
 *
 * 軌道環以慣性座標（TEME）回傳，不做任何時間相關的旋轉。
 * 主執行緒只要對整條線套一個繞 Z 軸、角度為當下恆星時的旋轉矩陣，
 * 就得到此刻的軌道環 —— 而且會隨地球自轉平順轉動，不必每秒重算一次。
 *
 * 地面軌跡則相反，必須各取樣點各自用該時刻的恆星時，才會是真正的星下點路徑。
 */
function buildOrbit(index: number, timeMs: number, samples: number) {
  const sat = satrecs[index];
  if (!sat) return;

  const minutes = periodMinutes(sat);
  const ring = new Float32Array(samples * 3);
  const track: number[] = [];

  let ringValid = 0;
  let lastLon = Number.NaN;

  for (let i = 0; i < samples; i += 1) {
    // 以當下為中心前後各半圈：軌道環仍是完整橢圓，地面軌跡則同時看得到來向與去向。
    const t = timeMs + (i / (samples - 1) - 0.5) * minutes * 60_000;
    const when = new Date(t);
    const pv = propagate(sat, when);
    if (!pv?.position) continue;

    // 軌道環：保留慣性座標，交由主執行緒以模型矩陣旋轉。
    ring[i * 3] = pv.position.x * 1000;
    ring[i * 3 + 1] = pv.position.y * 1000;
    ring[i * 3 + 2] = pv.position.z * 1000;
    ringValid += 1;

    // 地面軌跡：用該取樣時刻自己的恆星時 → 呈現真實星下點。
    const geo = eciToGeodetic(pv.position, gstime(when));
    const lon = radiansToDegrees(geo.longitude);
    const lat = radiansToDegrees(geo.latitude);

    // 跨越換日線時插入斷點，否則折線會橫貫整個地球。
    if (!Number.isNaN(lastLon) && Math.abs(lon - lastLon) > 180) {
      track.push(Number.NaN, Number.NaN);
    }
    lastLon = lon;
    track.push(lon, lat);
  }

  const trackArray = new Float32Array(track);
  post(
    {
      type: 'orbit',
      index,
      periodMinutes: minutes,
      ringPointCount: ringValid,
      ring,
      track: trackArray,
    },
    [ring.buffer, trackArray.buffer],
  );
}

/**
 * 過境預報：先以粗步長掃出仰角超過門檻的區段，再用二分法收斂起訖時刻。
 * 純粗掃會漏掉短暫過境，純細掃又太慢，粗掃加細修是兩者的折衷。
 */
function predictPasses(
  index: number,
  fromMs: number,
  hours: number,
  station: { latitude: number; longitude: number; height: number; minElevation: number },
) {
  const sat = satrecs[index];
  if (!sat) {
    post({ type: 'passes', index, passes: [] });
    return;
  }

  const observer = {
    latitude: degreesToRadians(station.latitude),
    longitude: degreesToRadians(station.longitude),
    height: station.height / 1000, // 公尺轉公里
  };

  const elevationAt = (ms: number): number => {
    const when = new Date(ms);
    const pv = propagate(sat, when);
    if (!pv?.position) return -Math.PI;
    const ecf = eciToEcf(pv.position, gstime(when));
    return ecfToLookAngles(observer, ecf).elevation;
  };

  const minEl = degreesToRadians(station.minElevation);
  const endMs = fromMs + hours * 3_600_000;
  // 低軌過境最短約 3-4 分鐘，30 秒步長足以偵測到，又不至於太慢。
  const coarseStep = 30_000;

  const passes: PassPrediction[] = [];
  let prevEl = elevationAt(fromMs);
  let prevT = fromMs;

  for (let t = fromMs + coarseStep; t <= endMs && passes.length < 50; t += coarseStep) {
    const el = elevationAt(t);

    if (prevEl < minEl && el >= minEl) {
      // 升起：在 [prevT, t] 內二分找出精確跨越點。
      const start = bisect(elevationAt, prevT, t, minEl, true);

      // 從升起點往後找落下點。
      let setT = t;
      let setPrev = el;
      let setPrevT = t;
      let found = false;
      for (let u = t + coarseStep; u <= endMs; u += coarseStep) {
        const e2 = elevationAt(u);
        if (setPrev >= minEl && e2 < minEl) {
          setT = bisect(elevationAt, setPrevT, u, minEl, false);
          found = true;
          break;
        }
        setPrev = e2;
        setPrevT = u;
      }
      if (!found) break; // 過境延伸到視窗之外，不列入以免資料不完整

      // 三分搜尋最大仰角時刻。
      const { time: culmination, elevation: maxEl } = findCulmination(elevationAt, start, setT);

      passes.push({
        start,
        end: setT,
        culmination,
        maxElevation: radiansToDegrees(maxEl),
        startAzimuth: azimuthAt(sat, observer, start),
        endAzimuth: azimuthAt(sat, observer, setT),
        durationSeconds: Math.round((setT - start) / 1000),
        ...classifyVisual(sat, start, setT),
      });

      t = setT;
      prevEl = elevationAt(setT);
      prevT = setT;
      continue;
    }

    prevEl = el;
    prevT = t;
  }

  post({ type: 'passes', index, passes });
}

/**
 * 判定一次過境是否為肉眼可見。
 *
 * 幾何上通過地平線以上只代表能用無線電追蹤。肉眼要看得見，還必須同時滿足
 * 衛星本身受陽光照射、而觀測者所在地已經夠暗這兩個條件 —— 這正是為什麼
 * 目視過境幾乎都集中在日出前與日落後的一兩小時內。
 *
 * 只回報幾何過境會誤導想實際走到戶外觀星的使用者，因此這個判定是必要的。
 */
function classifyVisual(
  sat: SatRec,
  startMs: number,
  endMs: number,
): {
  visual: boolean;
  visualStart: number | null;
  visualEnd: number | null;
  reason: 'visible' | 'satellite-eclipsed' | 'observer-daylight';
} {
  const SAMPLES = 24;
  let firstVisual: number | null = null;
  let lastVisual: number | null = null;
  let anySunlit = false;
  let anyDark = false;

  for (let i = 0; i <= SAMPLES; i += 1) {
    const t = startMs + ((endMs - startMs) * i) / SAMPLES;
    const when = new Date(t);

    const observerDark = sunElevationDeg(when) < OBSERVER_DARK_ELEVATION_DEG;
    if (observerDark) anyDark = true;
    if (!observerDark) continue;

    const sunlit = satelliteShadow(sat, when) < SUNLIT_SHADOW_MAX;
    if (sunlit) anySunlit = true;
    if (!sunlit) continue;

    if (firstVisual == null) firstVisual = Math.round(t);
    lastVisual = Math.round(t);
  }

  if (firstVisual != null) {
    return { visual: true, visualStart: firstVisual, visualEnd: lastVisual, reason: 'visible' };
  }
  return {
    visual: false,
    visualStart: null,
    visualEnd: null,
    // 天沒黑與衛星在地影是兩種不同的原因，分開講才有參考價值。
    reason: anyDark && !anySunlit ? 'satellite-eclipsed' : 'observer-daylight',
  };
}

function azimuthAt(
  sat: SatRec,
  observer: { latitude: number; longitude: number; height: number },
  ms: number,
): number {
  const when = new Date(ms);
  const pv = propagate(sat, when);
  if (!pv?.position) return 0;
  const ecf = eciToEcf(pv.position, gstime(when));
  return radiansToDegrees(ecfToLookAngles(observer, ecf).azimuth);
}

/** 在 [lo, hi] 內二分逼近仰角跨越 target 的時刻，收斂到約一秒。 */
function bisect(
  f: (ms: number) => number,
  lo: number,
  hi: number,
  target: number,
  rising: boolean,
): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 20 && b - a > 1000; i += 1) {
    const mid = (a + b) / 2;
    const v = f(mid);
    const above = v >= target;
    if (above === rising) b = mid;
    else a = mid;
  }
  return Math.round((a + b) / 2);
}

/** 三分搜尋仰角極大值。仰角在單次過境內是單峰函數，適用此法。 */
function findCulmination(
  f: (ms: number) => number,
  lo: number,
  hi: number,
): { time: number; elevation: number } {
  let a = lo;
  let b = hi;
  for (let i = 0; i < 40 && b - a > 1000; i += 1) {
    const m1 = a + (b - a) / 3;
    const m2 = b - (b - a) / 3;
    if (f(m1) < f(m2)) a = m1;
    else b = m2;
  }
  const t = Math.round((a + b) / 2);
  return { time: t, elevation: f(t) };
}

self.onmessage = async (event: MessageEvent<Request>) => {
  const msg = event.data;
  try {
    if (msg.type === 'init') {
      if (!runtime) {
        runtime = await createSingleThreadRuntime();
      }
      init(msg.satellites);
      return;
    }

    if (msg.type === 'setConjunctionThreshold') {
      conjunctionThresholdKm = msg.thresholdKm;
      // 門檻改變時立刻重掃，不必等下一個間隔。
      lastConjunctionAt = -Infinity;
      return;
    }

    if (msg.type === 'setDetail') {
      detailIndex = msg.index;
      if (msg.frequencyMHz != null) detailFrequencyMHz = msg.frequencyMHz;
      return;
    }

    if (msg.type === 'setStation') {
      observer = {
        latitude: degreesToRadians(msg.station.latitude),
        longitude: degreesToRadians(msg.station.longitude),
        height: msg.station.height / 1000, // 公尺轉公里
      };
      observerMinElevation = msg.station.minElevation;
      return;
    }

    if (!propagator) return; // 尚未初始化完成，忽略先到的請求

    switch (msg.type) {
      case 'propagate':
        propagateFrame(msg.seq, msg.timeMs, msg.recycle);
        break;
      case 'orbit':
        buildOrbit(msg.index, msg.timeMs, msg.samples ?? 240);
        break;
      case 'passes':
        predictPasses(msg.index, msg.fromMs, msg.hours, msg.station);
        break;
    }
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
