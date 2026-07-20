/**
 * 衛星導航的精度因子（Dilution of Precision）計算。
 *
 * DOP 描述的是「幾何品質」：即使每顆衛星的測距誤差都相同，接收機能定出的
 * 位置精度仍取決於這些衛星散布在天空中的形狀。全部擠在同一方向時解算病態，
 * 均勻散布時解算良好。這是導航工程判讀星座可用性的核心指標，
 * 而它需要的視線角，本平台每幀都已經算好了。
 */

export interface DopObservation {
  /** 方位角，度。自正北順時針。 */
  azimuth: number;
  /** 仰角，度。 */
  elevation: number;
}

export interface DopResult {
  /** 參與解算的衛星數。少於四顆無法定位。 */
  count: number;
  /** 幾何精度因子，含時間項。 */
  gdop: number;
  /** 位置精度因子。 */
  pdop: number;
  /** 水平精度因子。 */
  hdop: number;
  /** 垂直精度因子。 */
  vdop: number;
  /** 時間精度因子。 */
  tdop: number;
}

const DEG = Math.PI / 180;

/**
 * 由可見衛星的視線角計算 DOP。
 *
 * 每顆衛星在東-北-天座標下的單位視線向量構成幾何矩陣 G，
 * 協因數矩陣 Q = (Gᵀ·G)⁻¹ 的對角元素即為各項 DOP 的平方。
 *
 * 回傳 null 表示幾何條件不足以定位：不足四顆，或這些衛星共面到
 * 讓矩陣近乎奇異（例如全部集中在天空的同一小塊區域）。
 */
export function computeDop(observations: DopObservation[]): DopResult | null {
  // 四個未知數（三維位置加接收機時鐘偏差）至少需要四個觀測量。
  if (observations.length < 4) return null;

  // 累積 GᵀG。直接累加避免建立 n×4 的中間矩陣。
  const ata = [
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
    [0, 0, 0, 0],
  ];

  for (const obs of observations) {
    const el = obs.elevation * DEG;
    const az = obs.azimuth * DEG;
    const cosEl = Math.cos(el);

    // 接收機指向衛星的單位向量，取負號後即為觀測方程式的係數。
    const row = [-cosEl * Math.sin(az), -cosEl * Math.cos(az), -Math.sin(el), 1];

    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 4; j += 1) {
        ata[i][j] += row[i] * row[j];
      }
    }
  }

  const q = invert4x4(ata);
  if (!q) return null;

  const [qxx, qyy, qzz, qtt] = [q[0][0], q[1][1], q[2][2], q[3][3]];
  // 對角元素必須為正；出現負值代表數值上已經失去意義。
  if (qxx < 0 || qyy < 0 || qzz < 0 || qtt < 0) return null;

  return {
    count: observations.length,
    gdop: Math.sqrt(qxx + qyy + qzz + qtt),
    pdop: Math.sqrt(qxx + qyy + qzz),
    hdop: Math.sqrt(qxx + qyy),
    vdop: Math.sqrt(qzz),
    tdop: Math.sqrt(qtt),
  };
}

/** 以部分主元消去法求 4×4 反矩陣。奇異或接近奇異時回傳 null。 */
function invert4x4(m: number[][]): number[][] | null {
  // 建立 [M | I] 的增廣矩陣。
  const a = m.map((row, i) => [...row, ...[0, 1, 2, 3].map((j) => (i === j ? 1 : 0))]);

  for (let col = 0; col < 4; col += 1) {
    // 選絕對值最大的列作為主元，避免小主元放大捨入誤差。
    let pivot = col;
    for (let r = col + 1; r < 4; r += 1) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [a[col], a[pivot]] = [a[pivot], a[col]];

    const d = a[col][col];
    for (let j = 0; j < 8; j += 1) a[col][j] /= d;

    for (let r = 0; r < 4; r += 1) {
      if (r === col) continue;
      const f = a[r][col];
      if (f === 0) continue;
      for (let j = 0; j < 8; j += 1) a[r][j] -= f * a[col][j];
    }
  }

  return a.map((row) => row.slice(4));
}

/**
 * 依 PDOP 給出評等。
 * 分界採用衛星導航領域的通行慣例。
 */
export function dopGrade(pdop: number): { label: string; tone: 'good' | 'fair' | 'poor' } {
  if (pdop <= 2) return { label: '極佳', tone: 'good' };
  if (pdop <= 5) return { label: '良好', tone: 'good' };
  if (pdop <= 10) return { label: '尚可', tone: 'fair' };
  if (pdop <= 20) return { label: '不佳', tone: 'poor' };
  return { label: '極差', tone: 'poor' };
}
