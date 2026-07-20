import PropagatorWorker from '../workers/propagator.worker?worker';
import type {
  SatelliteRecord,
  PassPrediction,
  SatelliteDetail,
  ConjunctionReport,
} from '../types';

export interface Frame {
  timeMs: number;
  count: number;
  computeMs: number;
  positions: Float32Array; // ECF 公尺，stride 3
  geodetic: Float32Array; // 緯度/經度（度）、高度（公里），stride 3
  valid: Uint8Array;
  /** 地影遮蔽比例，0 = 完全受照，1 = 本影，中間值為半影。stride 1。 */
  shadow: Float32Array;
  /** 相對觀測站的方位角、仰角（度）與斜距（公里），stride 3。 */
  lookAngles: Float32Array;
  /** 此刻仰角高於觀測站門檻的衛星數。 */
  visibleFromStation: number;
  /** 此刻受陽光照射的衛星數。 */
  sunlitCount: number;
  /** 選定目標的單目標細節（都卜勒、徑向速度），未選取時為 null。 */
  detail: SatelliteDetail | null;
  /** 觀測站所在地此刻的太陽仰角，度。負值代表太陽在地平線以下。 */
  observerSunElevation: number;
  /** 接近篩查結果。僅在篩查實際執行的那一幀有值。 */
  conjunctions: ConjunctionReport | null;
}

export interface OrbitResult {
  index: number;
  periodMinutes: number;
  ring: Float32Array; // ECF 公尺，stride 3
  track: Float32Array; // 經度/緯度（度）交錯，NaN 代表換日線斷點
}

type FrameListener = (frame: Frame) => void;

/**
 * 主執行緒這一側的傳播器代理。
 *
 * 資料流刻意完全繞開 React：每秒十餘幀、每幀近 400KB 的位置資料若走 state，
 * 光是協調重繪就會吃掉所有效能餘裕。訂閱者直接拿到 TypedArray 自行處理。
 */
export class PropagatorClient {
  private worker: Worker;
  private listeners = new Set<FrameListener>();
  private seq = 0;
  private awaitingFrame = false;
  private lastRequestAt = 0;
  private running = false;
  private timer: number | null = null;

  /** 上一幀用完的緩衝區，隨下一次請求交還給 Worker 重複使用。 */
  private recycle: Frame | null = null;

  private readyResolve: ((info: { count: number; failed: number }) => void) | null = null;
  private orbitResolvers = new Map<number, (r: OrbitResult) => void>();
  private passResolvers = new Map<number, (p: PassPrediction[]) => void>();

  /** 模擬時間的唯一來源，由 Cesium 時鐘提供。 */
  getTime: () => number = () => Date.now();

  /** 兩次傳播請求的最小間隔。約 15Hz，在畫面流暢與運算量之間取得平衡。 */
  minIntervalMs = 66;

  constructor() {
    this.worker = new PropagatorWorker();
    this.worker.onmessage = (e) => this.handleMessage(e.data);
    this.worker.onerror = (e) => console.error('[propagator] worker 錯誤', e.message);
  }

  init(satellites: SatelliteRecord[]): Promise<{ count: number; failed: number }> {
    return new Promise((resolve) => {
      this.readyResolve = resolve;
      this.worker.postMessage({ type: 'init', satellites });
    });
  }

  onFrame(cb: FrameListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.pump();
  }

  stop() {
    this.running = false;
    if (this.timer != null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 自我計時的請求迴圈：永遠等前一幀回來才送下一幀。
   * 這樣一來 Worker 再慢也不會累積待處理佇列，天然具備背壓。
   */
  private pump() {
    if (!this.running || this.awaitingFrame) return;

    const now = performance.now();
    const wait = Math.max(0, this.minIntervalMs - (now - this.lastRequestAt));
    if (wait > 0) {
      this.timer = self.setTimeout(() => {
        this.timer = null;
        this.pump();
      }, wait);
      return;
    }

    this.lastRequestAt = now;
    this.awaitingFrame = true;
    this.seq += 1;

    const recycle = this.recycle;
    this.recycle = null;

    if (recycle) {
      const buffers = [
        recycle.positions.buffer,
        recycle.geodetic.buffer,
        recycle.valid.buffer,
        recycle.shadow.buffer,
        recycle.lookAngles.buffer,
      ];
      this.worker.postMessage(
        {
          type: 'propagate',
          seq: this.seq,
          timeMs: this.getTime(),
          recycle: {
            positions: buffers[0],
            geodetic: buffers[1],
            valid: buffers[2],
            shadow: buffers[3],
            lookAngles: buffers[4],
          },
        },
        buffers,
      );
    } else {
      this.worker.postMessage({ type: 'propagate', seq: this.seq, timeMs: this.getTime() });
    }
  }

  /**
   * 指定要逐幀計算細節的目標。
   * 都卜勒與徑向速度只有選定的那一顆需要，沒必要對全目錄計算。
   */
  setDetailTarget(index: number | null, frequencyMHz?: number) {
    this.worker.postMessage({ type: 'setDetail', index, frequencyMHz });
  }

  /** 設定接近篩查的距離門檻（公里）。傳入 0 停用。 */
  setConjunctionThreshold(thresholdKm: number) {
    this.worker.postMessage({ type: 'setConjunctionThreshold', thresholdKm });
  }

  /** 更新觀測站。視線角是每幀批次計算的一部分，Worker 必須自行保有這份狀態。 */
  setStation(station: {
    latitude: number;
    longitude: number;
    height: number;
    minElevation: number;
  }) {
    this.worker.postMessage({ type: 'setStation', station });
  }

  requestOrbit(index: number, timeMs: number, samples = 240): Promise<OrbitResult> {
    return new Promise((resolve) => {
      this.orbitResolvers.set(index, resolve);
      this.worker.postMessage({ type: 'orbit', index, timeMs, samples });
    });
  }

  requestPasses(
    index: number,
    fromMs: number,
    hours: number,
    station: { latitude: number; longitude: number; height: number; minElevation: number },
  ): Promise<PassPrediction[]> {
    return new Promise((resolve) => {
      this.passResolvers.set(index, resolve);
      this.worker.postMessage({ type: 'passes', index, fromMs, hours, station });
    });
  }

  private handleMessage(data: {
    type: string;
    [key: string]: unknown;
  }) {
    switch (data.type) {
      case 'ready':
        this.readyResolve?.({ count: data.count as number, failed: data.failed as number });
        this.readyResolve = null;
        break;

      case 'frame': {
        this.awaitingFrame = false;
        const frame: Frame = {
          timeMs: data.timeMs as number,
          count: data.count as number,
          computeMs: data.computeMs as number,
          positions: data.positions as Float32Array,
          geodetic: data.geodetic as Float32Array,
          valid: data.valid as Uint8Array,
          shadow: data.shadow as Float32Array,
          lookAngles: data.lookAngles as Float32Array,
          visibleFromStation: data.visibleFromStation as number,
          sunlitCount: data.sunlitCount as number,
          detail: (data.detail as SatelliteDetail | null) ?? null,
          observerSunElevation: data.observerSunElevation as number,
          conjunctions: (data.conjunctions as ConjunctionReport | null) ?? null,
        };
        for (const cb of this.listeners) cb(frame);
        // 訂閱者已同步取用完畢，緩衝區可以安全交還。
        this.recycle = frame;
        this.pump();
        break;
      }

      case 'orbit': {
        const idx = data.index as number;
        this.orbitResolvers.get(idx)?.({
          index: idx,
          periodMinutes: data.periodMinutes as number,
          ring: data.ring as Float32Array,
          track: data.track as Float32Array,
        });
        this.orbitResolvers.delete(idx);
        break;
      }

      case 'passes': {
        const idx = data.index as number;
        this.passResolvers.get(idx)?.(data.passes as PassPrediction[]);
        this.passResolvers.delete(idx);
        break;
      }

      case 'error':
        console.error('[propagator]', data.message);
        break;
    }
  }

  dispose() {
    this.stop();
    this.worker.terminate();
    this.listeners.clear();
  }
}
