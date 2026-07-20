import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyRegime, classifyObjectType, SATCAT_TYPE_MAP, ownerLabel } from './groups.js';
import { assignCoLocationGroups } from './catalog.js';
import { parseSatcatCsv } from './celestrak.js';

/**
 * 目錄分類邏輯的回歸測試。
 *
 * 這些判定會影響前端的篩選、著色與接近篩查。分錯了不會拋錯，
 * 只會讓使用者看到錯誤的分組，因此以真實衛星的已知參數作為基準。
 */

test('classifyRegime：以真實衛星的平均運動判定軌道帶', () => {
  // ISS：15.49 圈/日，週期 93 分鐘。
  assert.equal(classifyRegime(15.49056873, 0.00068137), 'LEO');
  // 太陽同步的氣象衛星，約 14.2 圈/日。
  assert.equal(classifyRegime(14.2, 0.001), 'LEO');
  // GPS：每恆星日兩圈，約 2.005 圈/日。
  assert.equal(classifyRegime(2.0056, 0.0001), 'MEO');
  // 同步軌道：每恆星日一圈。
  assert.equal(classifyRegime(1.0027, 0.0002), 'GEO');
});

test('classifyRegime：高離心率軌道獨立成類', () => {
  // Molniya 軌道週期約半日，但離心率極高，不應被歸為 MEO。
  assert.equal(classifyRegime(2.006, 0.74), 'HEO');
  // 即使週期落在同步軌道區間，高離心率仍優先。
  assert.equal(classifyRegime(1.0027, 0.3), 'HEO');
});

test('classifyRegime：無效輸入回傳未知而非拋出錯誤', () => {
  assert.equal(classifyRegime(0, 0), 'unknown');
  assert.equal(classifyRegime(-1, 0), 'unknown');
  assert.equal(classifyRegime(Number.NaN, 0), 'unknown');
});

test('classifyObjectType：依 CelesTrak 命名慣例分辨物件性質', () => {
  assert.equal(classifyObjectType('COSMOS 1408 DEB'), 'debris');
  assert.equal(classifyObjectType('FALCON 9 R/B'), 'rocket-body');
  assert.equal(classifyObjectType('ISS (ZARYA)'), 'payload');
  assert.equal(classifyObjectType('STARLINK-4021'), 'payload');
  assert.equal(classifyObjectType(''), 'payload');
  assert.equal(classifyObjectType(null), 'payload');
});

test('SATCAT_TYPE_MAP：官方代碼對應到本平台分類', () => {
  assert.equal(SATCAT_TYPE_MAP.PAY, 'payload');
  assert.equal(SATCAT_TYPE_MAP['R/B'], 'rocket-body');
  assert.equal(SATCAT_TYPE_MAP.DEB, 'debris');
});

test('ownerLabel：已知代碼給中文，未知代碼原樣顯示', () => {
  assert.equal(ownerLabel('US'), '美國');
  assert.equal(ownerLabel('PRC'), '中國');
  // 未收錄的代碼不應被吞掉或變成「未知」。
  assert.equal(ownerLabel('XYZ'), 'XYZ');
  assert.equal(ownerLabel(null), '未知');
});

test('assignCoLocationGroups：共用根數者標為同群', () => {
  // 模擬太空站的兩個艙段：元素集完全相同。
  const shared = {
    EPOCH: '2026-07-20T02:00:00',
    MEAN_MOTION: 15.49,
    ECCENTRICITY: 0.0007,
    INCLINATION: 51.63,
    RA_OF_ASC_NODE: 137.27,
    ARG_OF_PERICENTER: 316.7,
    MEAN_ANOMALY: 43.3,
  };
  const sats = [
    { ...shared, OBJECT_NAME: 'STATION MODULE A', coLocationGroup: null },
    { ...shared, OBJECT_NAME: 'STATION MODULE B', coLocationGroup: null },
    { ...shared, OBJECT_NAME: 'DOCKED SPACECRAFT', coLocationGroup: null },
    // 只差一個欄位就是獨立追蹤的物件。
    { ...shared, MEAN_ANOMALY: 43.4, OBJECT_NAME: 'NEARBY DEBRIS', coLocationGroup: null },
  ];

  const result = assignCoLocationGroups(sats);

  assert.equal(result.groups, 1);
  assert.equal(result.objects, 3);
  assert.equal(sats[0].coLocationGroup, 0);
  assert.equal(sats[1].coLocationGroup, 0);
  assert.equal(sats[2].coLocationGroup, 0);
  // 根數有差異者必須維持獨立，否則真正的接近會被誤排除。
  assert.equal(sats[3].coLocationGroup, null);
});

test('assignCoLocationGroups：全部獨立時不建立任何群組', () => {
  const sats = [1, 2, 3].map((i) => ({
    EPOCH: '2026-07-20T02:00:00',
    MEAN_MOTION: 15 + i * 0.01,
    ECCENTRICITY: 0.001,
    INCLINATION: 51,
    RA_OF_ASC_NODE: 0,
    ARG_OF_PERICENTER: 0,
    MEAN_ANOMALY: 0,
    coLocationGroup: null,
  }));

  const result = assignCoLocationGroups(sats);
  assert.equal(result.groups, 0);
  assert.equal(result.objects, 0);
  assert.ok(sats.every((s) => s.coLocationGroup === null));
});

test('parseSatcatCsv：解析欄位並濾除已再入的物件', () => {
  const csv = [
    'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER,LAUNCH_DATE,LAUNCH_SITE,DECAY_DATE,PERIOD,INCLINATION,APOGEE,PERIGEE,RCS,DATA_STATUS_CODE,ORBIT_CENTER,ORBIT_TYPE',
    'ISS (ZARYA),1998-067A,25544,PAY,+,ISS,1998-11-20,TYMSC,,92.9,51.6,420,410,399.0524,,EA,ORB',
    // 已再入：有 DECAY_DATE，不應出現在結果中。
    'SL-1 R/B,1957-001A,1,R/B,D,CIS,1957-10-04,TYMSC,1957-12-01,96.19,65.10,938,214,20.4200,,EA,IMP',
    'HST,1990-037B,20580,PAY,+,US,1990-04-24,AFETR,,95.4,28.5,540,535,28.0799,,EA,ORB',
  ].join('\n');

  const rows = parseSatcatCsv(csv);

  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    id: 25544,
    type: 'PAY',
    owner: 'ISS',
    launch: '1998-11-20',
    site: 'TYMSC',
    rcs: 399.0524,
  });
  assert.equal(rows[1].id, 20580);
  assert.equal(rows[1].owner, 'US');
});

test('parseSatcatCsv：RCS 留空時為 null 而非零', () => {
  const csv = [
    'OBJECT_NAME,OBJECT_ID,NORAD_CAT_ID,OBJECT_TYPE,OPS_STATUS_CODE,OWNER,LAUNCH_DATE,LAUNCH_SITE,DECAY_DATE,PERIOD,INCLINATION,APOGEE,PERIGEE,RCS,DATA_STATUS_CODE,ORBIT_CENTER,ORBIT_TYPE',
    'NOAA 20,2017-073A,43013,PAY,+,US,2017-11-18,AFWTR,,101.4,98.7,830,825,,,EA,ORB',
  ].join('\n');

  const rows = parseSatcatCsv(csv);
  // 零與「未公開」是不同的意思，不可混為一談。
  assert.equal(rows[0].rcs, null);
});

test('parseSatcatCsv：欄位結構不符時明確失敗', () => {
  assert.throws(() => parseSatcatCsv('WRONG,HEADER\n1,2'), /欄位結構/);
  assert.throws(() => parseSatcatCsv(''), /內容過短/);
});
