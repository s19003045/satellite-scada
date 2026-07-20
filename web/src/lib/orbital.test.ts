import { describe, it, expect } from 'vitest';

import {
  deriveElements,
  footprintRadiusKm,
  evaluateAlerts,
  azimuthToCompass,
  EARTH_RADIUS_KM,
} from './orbital';
import type { SatelliteRecord } from '../types';

/**
 * 軌道數學的回歸測試。
 *
 * 這些函式的錯誤都是靜默的 —— 畫面照樣動、數字照樣跳，只是全都不對。
 * 因此測試一律對照可獨立查證的物理量（真實衛星的公開軌道參數、
 * 克卜勒關係的閉式解），而非對照實作自己算出來的值。
 */

function record(overrides: Partial<SatelliteRecord> = {}): SatelliteRecord {
  return {
    OBJECT_NAME: 'TEST',
    OBJECT_ID: '2020-001A',
    EPOCH: new Date().toISOString(),
    MEAN_MOTION: 15,
    ECCENTRICITY: 0.001,
    INCLINATION: 51.6,
    RA_OF_ASC_NODE: 0,
    ARG_OF_PERICENTER: 0,
    MEAN_ANOMALY: 0,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
    NORAD_CAT_ID: 99999,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 1,
    BSTAR: 0.0001,
    MEAN_MOTION_DOT: 0,
    MEAN_MOTION_DDOT: 0,
    constellation: null,
    objectType: 'payload',
    regime: 'LEO',
    owner: null,
    launchDate: null,
    launchSite: null,
    rcs: null,
    debrisCloud: null,
    coLocationGroup: null,
    ...overrides,
  };
}

describe('deriveElements', () => {
  it('由 ISS 的實際根數推出正確的軌道量', () => {
    // 取自 CelesTrak 的真實 ISS 元素集。
    const iss = record({
      OBJECT_NAME: 'ISS (ZARYA)',
      NORAD_CAT_ID: 25544,
      MEAN_MOTION: 15.49056873,
      ECCENTRICITY: 0.00068137,
      INCLINATION: 51.6315,
    });

    const d = deriveElements(iss);

    // ISS 每天繞地球約 15.5 圈，週期約 93 分鐘。
    expect(d.periodMinutes).toBeCloseTo(92.96, 1);
    // 實際運行高度在 400-430 公里之間。
    expect(d.apogeeKm).toBeGreaterThan(400);
    expect(d.apogeeKm).toBeLessThan(440);
    expect(d.perigeeKm).toBeGreaterThan(400);
    expect(d.perigeeKm).toBeLessThan(440);
    // 近圓軌道，遠近地點差距很小。
    expect(d.apogeeKm - d.perigeeKm).toBeLessThan(20);
    // 低軌速度約 7.66 km/s。
    expect(d.meanVelocityKmS).toBeCloseTo(7.66, 1);
  });

  it('對地球同步軌道給出教科書上的半長軸與高度', () => {
    // 恆星日一圈：每日 1.00273790935 圈。
    const geo = record({ MEAN_MOTION: 1.00273790935, ECCENTRICITY: 0 });
    const d = deriveElements(geo);

    // 同步軌道半徑 42,164 km、高度 35,786 km 是標準值。
    expect(d.semiMajorAxisKm).toBeCloseTo(42164, 0);
    expect(d.apogeeKm).toBeCloseTo(35786, 0);
    expect(d.perigeeKm).toBeCloseTo(35786, 0);
    // 週期一恆星日 = 1436.07 分鐘。
    expect(d.periodMinutes).toBeCloseTo(1436.07, 1);
    // 同步軌道速度約 3.07 km/s。
    expect(d.meanVelocityKmS).toBeCloseTo(3.07, 1);
  });

  it('遠近地點的差距與離心率成正比', () => {
    const e = 0.1;
    const d = deriveElements(record({ MEAN_MOTION: 2, ECCENTRICITY: e }));
    // apogee − perigee = 2·a·e，這是橢圓的定義關係。
    expect(d.apogeeKm - d.perigeeKm).toBeCloseTo(2 * d.semiMajorAxisKm * e, 6);
  });

  it('根數年齡以曆元為準', () => {
    const epoch = new Date('2026-07-01T00:00:00Z').toISOString();
    const now = new Date('2026-07-11T00:00:00Z').getTime();
    expect(deriveElements(record({ EPOCH: epoch }), now).epochAgeDays).toBeCloseTo(10, 6);
  });

  it('平均運動為零時不產生數值而非拋出錯誤', () => {
    const d = deriveElements(record({ MEAN_MOTION: 0 }));
    expect(Number.isNaN(d.periodMinutes)).toBe(true);
  });
});

describe('footprintRadiusKm', () => {
  it('ISS 高度的地表覆蓋半徑約 2,250 km', () => {
    // 高度 420 km 時，地心角 λ = acos(Re/(Re+h))，地表弧長 = Re·λ。
    expect(footprintRadiusKm(420)).toBeCloseTo(2252, -1);
  });

  it('同步軌道的覆蓋半徑約 9,050 km', () => {
    // 這是單顆同步衛星能看到的地表範圍，約佔地球表面的三分之一。
    expect(footprintRadiusKm(35786)).toBeCloseTo(9050, -2);
  });

  it('高度越高覆蓋越廣，且上界為地球四分之一周長', () => {
    expect(footprintRadiusKm(1000)).toBeGreaterThan(footprintRadiusKm(400));
    // 高度趨近無限遠時，λ → 90°，弧長 → Re·π/2。
    const limit = (EARTH_RADIUS_KM * Math.PI) / 2;
    expect(footprintRadiusKm(1e9)).toBeLessThan(limit);
    expect(footprintRadiusKm(1e9)).toBeGreaterThan(limit * 0.999);
  });

  it('高度為零或負值時回傳零', () => {
    expect(footprintRadiusKm(0)).toBe(0);
    expect(footprintRadiusKm(-10)).toBe(0);
  });
});

describe('evaluateAlerts', () => {
  const now = Date.parse('2026-07-20T00:00:00Z');
  const freshEpoch = new Date(now - 3600_000).toISOString();

  it('近地點過低者判定為再入在即', () => {
    // 近地點 150 km：n 約 16.4 圈/日可得此高度。
    const alerts = evaluateAlerts([record({ MEAN_MOTION: 16.5, EPOCH: freshEpoch })], now);
    expect(alerts[0]?.code).toBe('REENTRY_IMMINENT');
    expect(alerts[0]?.level).toBe('critical');
  });

  it('正常低軌衛星不觸發任何告警', () => {
    const alerts = evaluateAlerts(
      [record({ MEAN_MOTION: 15.49, ECCENTRICITY: 0.0007, EPOCH: freshEpoch })],
      now,
    );
    expect(alerts).toHaveLength(0);
  });

  it('根數過舊觸發精度提醒', () => {
    const stale = new Date(now - 20 * 86_400_000).toISOString();
    const alerts = evaluateAlerts(
      [record({ MEAN_MOTION: 15.49, ECCENTRICITY: 0.0007, EPOCH: stale })],
      now,
    );
    expect(alerts[0]?.code).toBe('STALE_ELEMENTS');
    expect(alerts[0]?.level).toBe('info');
  });

  it('阻力項異常大者觸發高阻力告警', () => {
    const alerts = evaluateAlerts(
      [record({ MEAN_MOTION: 15.0, ECCENTRICITY: 0.0007, BSTAR: 0.01, EPOCH: freshEpoch })],
      now,
    );
    expect(alerts[0]?.code).toBe('HIGH_DRAG');
  });

  it('依嚴重程度排序，緊急者在前', () => {
    const alerts = evaluateAlerts(
      [
        record({ NORAD_CAT_ID: 1, MEAN_MOTION: 15.49, EPOCH: new Date(now - 30 * 86_400_000).toISOString() }),
        record({ NORAD_CAT_ID: 2, MEAN_MOTION: 16.5, EPOCH: freshEpoch }),
      ],
      now,
    );
    expect(alerts[0].level).toBe('critical');
    expect(alerts[1].level).toBe('info');
  });

  it('數量上限生效', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      record({ NORAD_CAT_ID: i, MEAN_MOTION: 16.5, EPOCH: freshEpoch }),
    );
    expect(evaluateAlerts(many, now, 10)).toHaveLength(10);
  });
});

describe('azimuthToCompass', () => {
  it('主要方位對應正確', () => {
    expect(azimuthToCompass(0)).toBe('北');
    expect(azimuthToCompass(90)).toBe('東');
    expect(azimuthToCompass(180)).toBe('南');
    expect(azimuthToCompass(270)).toBe('西');
    expect(azimuthToCompass(45)).toBe('東北');
  });

  it('負值與超過一圈的角度都能正規化', () => {
    expect(azimuthToCompass(-90)).toBe('西');
    expect(azimuthToCompass(450)).toBe('東');
    expect(azimuthToCompass(360)).toBe('北');
  });
});
