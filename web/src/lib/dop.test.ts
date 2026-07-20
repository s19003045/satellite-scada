import { describe, it, expect } from 'vitest';

import { computeDop, dopGrade, type DopObservation } from './dop';

/**
 * DOP 計算的回歸測試。
 *
 * 核心是一個 4×4 矩陣反演，算錯了不會拋錯，只會安靜地給出錯誤的精度評估。
 * 因此測試對照的是不依賴實作的性質：反矩陣的定義、幾何直覺、
 * 以及觀測量增加時 DOP 必然單調不增的數學事實。
 */

/** 天頂一顆加上低仰角三顆均勻分布 —— 定位所需的最小可用幾何。 */
const MINIMAL: DopObservation[] = [
  { azimuth: 0, elevation: 90 },
  { azimuth: 0, elevation: 10 },
  { azimuth: 120, elevation: 10 },
  { azimuth: 240, elevation: 10 },
];

function spread(n: number): DopObservation[] {
  // 以黃金角散布方位，仰角錯開，模擬分布良好的多星座場景。
  return Array.from({ length: n }, (_, i) => ({
    azimuth: (i * 137.5) % 360,
    elevation: 10 + ((i * 29) % 80),
  }));
}

describe('computeDop', () => {
  it('不足四顆衛星時無法定位', () => {
    expect(computeDop([])).toBeNull();
    expect(computeDop(MINIMAL.slice(0, 3))).toBeNull();
  });

  it('四顆良好分布的衛星可解算，PDOP 大於 1', () => {
    const r = computeDop(MINIMAL);
    expect(r).not.toBeNull();
    expect(r!.count).toBe(4);
    // 觀測量剛好等於未知數時，幾何無冗餘，DOP 必然大於 1。
    expect(r!.pdop).toBeGreaterThan(1);
    expect(r!.pdop).toBeLessThan(5);
  });

  it('各項 DOP 之間滿足定義上的包含關係', () => {
    const r = computeDop(spread(20))!;
    // PDOP² = HDOP² + VDOP²，GDOP² = PDOP² + TDOP²。
    expect(r.pdop ** 2).toBeCloseTo(r.hdop ** 2 + r.vdop ** 2, 9);
    expect(r.gdop ** 2).toBeCloseTo(r.pdop ** 2 + r.tdop ** 2, 9);
    // 因此 GDOP 必然不小於 PDOP，PDOP 不小於 HDOP 與 VDOP。
    expect(r.gdop).toBeGreaterThanOrEqual(r.pdop);
    expect(r.pdop).toBeGreaterThanOrEqual(r.hdop);
    expect(r.pdop).toBeGreaterThanOrEqual(r.vdop);
  });

  it('全部擠在天空同一小塊區域時幾何病態', () => {
    const clustered: DopObservation[] = [
      { azimuth: 0, elevation: 80 },
      { azimuth: 2, elevation: 81 },
      { azimuth: 4, elevation: 82 },
      { azimuth: 6, elevation: 83 },
    ];
    const r = computeDop(clustered);
    // 共向叢聚無法區分位置與時鐘誤差，DOP 會爆炸性放大。
    expect(r === null || r.pdop > 100).toBe(true);
  });

  it('增加觀測量永遠不會使 DOP 變差', () => {
    // 這是最小平方解的基本性質，也是最能抓出矩陣運算錯誤的不變量。
    let previous = computeDop(MINIMAL)!.pdop;
    for (let n = 5; n <= 40; n += 1) {
      const current = computeDop([...MINIMAL, ...spread(n)])!.pdop;
      expect(current).toBeLessThanOrEqual(previous + 1e-9);
      previous = current;
    }
  });

  it('衛星夠多且分布良好時 PDOP 可低於 1', () => {
    // 「PDOP 至少為 1」是 GPS 單星座、可見四到八顆時代的經驗法則。
    // DOP 大致隨 √(1/n) 下降，四星座合解常有五、六十顆可見。
    const r = computeDop(spread(59))!;
    expect(r.pdop).toBeLessThan(1);
    expect(r.pdop).toBeGreaterThan(0.2);
  });

  it('對方位角整體旋轉不變', () => {
    // 旋轉觀測者的方位基準不改變幾何形狀，DOP 應完全相同。
    const base = computeDop(spread(12))!;
    const rotated = computeDop(
      spread(12).map((o) => ({ ...o, azimuth: (o.azimuth + 73) % 360 })),
    )!;
    expect(rotated.pdop).toBeCloseTo(base.pdop, 9);
    expect(rotated.vdop).toBeCloseTo(base.vdop, 9);
  });

  it('所有回傳值均為有限正數', () => {
    const r = computeDop(spread(30))!;
    for (const v of [r.gdop, r.pdop, r.hdop, r.vdop, r.tdop]) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThan(0);
    }
  });
});

describe('dopGrade', () => {
  it('依通行慣例分級', () => {
    expect(dopGrade(1).tone).toBe('good');
    expect(dopGrade(4).tone).toBe('good');
    expect(dopGrade(8).tone).toBe('fair');
    expect(dopGrade(15).tone).toBe('poor');
    expect(dopGrade(50).tone).toBe('poor');
  });
});
