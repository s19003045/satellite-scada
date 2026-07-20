import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { createHash } from 'node:crypto';

import {
  CONSTELLATIONS,
  DEBRIS_CLOUDS,
  SATCAT_TYPE_MAP,
  classifyObjectType,
  classifyRegime,
} from './groups.js';

/**
 * 標記共用同一組軌道根數的物件。
 *
 * 太空站的各個艙段、以及停靠其上的太空船，會各自擁有 NORAD 編號，
 * 但共用一組元素集 —— 因為它們實際上是同一個結構。實測目錄中有三組：
 * 國際太空站複合體（含停靠的載人與貨運船）、中國太空站，
 * 以及對接於 INTELSAT 10-02 上的延壽載具 MEV-2。
 *
 * 這些物件在幾何篩查中會呈現為零距離「接近」，佔掉大部分結果卻毫無意義。
 * 在此標上同群編號，讓篩查能排除同群配對。
 */
export function assignCoLocationGroups(satellites) {
  const seen = new Map();
  for (const sat of satellites) {
    // 完全相同的元素集才視為同體；根數只要有任何差異就是獨立追蹤的物件。
    const signature = [
      sat.EPOCH,
      sat.MEAN_MOTION,
      sat.ECCENTRICITY,
      sat.INCLINATION,
      sat.RA_OF_ASC_NODE,
      sat.ARG_OF_PERICENTER,
      sat.MEAN_ANOMALY,
    ].join('|');

    const bucket = seen.get(signature);
    if (bucket) bucket.push(sat);
    else seen.set(signature, [sat]);
  }

  let groupId = 0;
  let objects = 0;
  for (const bucket of seen.values()) {
    if (bucket.length < 2) continue;
    for (const sat of bucket) sat.coLocationGroup = groupId;
    groupId += 1;
    objects += bucket.length;
  }

  return { groups: groupId, objects };
}

/**
 * 建立完整目錄：以 CelesTrak 的 `active` 分組為主名冊，
 * 再用各星座分組檔的 NORAD ID 名冊替每顆衛星貼上星座標籤。
 */
export class CatalogService {
  constructor({ client, logger }) {
    this.client = client;
    this.logger = logger;
    this.snapshot = null;
    /** 預先序列化與壓縮的回應內容，見 serialize()。 */
    this.wire = null;
    this.building = null;
  }

  /** 回傳目前目錄與其預先編碼的回應內容；過期時重建，呼叫端不必等待第二次抓取。 */
  async get({ force = false } = {}) {
    if (this.snapshot && this.wire && !force) {
      return { snapshot: this.snapshot, wire: this.wire };
    }
    if (this.building) return this.building;

    this.building = this.build({ force })
      .then((snap) => {
        this.snapshot = snap;
        this.wire = this.serialize(snap);
        return { snapshot: this.snapshot, wire: this.wire };
      })
      .finally(() => {
        this.building = null;
      });

    return this.building;
  }

  /**
   * 預先把目錄序列化並壓縮成可直接送出的位元組。
   *
   * 目錄約 6.7MB，每次請求重新 JSON.stringify 再壓縮是純粹的浪費 ——
   * 內容三小時才變動一次，這些工作做一次就好。既然成本已攤提到三小時，
   * 就用較高的壓縮等級換取更小的傳輸量。
   */
  serialize(snapshot) {
    const started = Date.now();
    const json = Buffer.from(JSON.stringify(snapshot), 'utf8');

    const gzip = gzipSync(json, { level: 9 });
    const brotli = brotliCompressSync(json, {
      params: {
        // 品質 5 在壓縮率與耗時之間取得平衡；品質 11 對這個大小要花上數十秒。
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: json.length,
      },
    });

    const etag = `"${createHash('sha1').update(json).digest('base64url')}"`;

    this.logger.info(
      {
        rawKB: Math.round(json.length / 1024),
        gzipKB: Math.round(gzip.length / 1024),
        brotliKB: Math.round(brotli.length / 1024),
        tookMs: Date.now() - started,
      },
      '目錄回應內容預先編碼完成',
    );

    return { json, gzip, brotli, etag };
  }

  async build({ force }) {
    const started = Date.now();
    const master = await this.client.getGroup('active', { force });

    // `active` 只含現役酬載。主要碎片雲另以專門分組提供，一併載入後
    // 「軌道碎片」這個分類才有實際內容，軌道環境的呈現也才完整。
    const cloudResults = await Promise.allSettled(
      DEBRIS_CLOUDS.map((c) => this.client.getGroup(c.celestrakGroup, { force })),
    );

    /** NORAD ID -> 碎片雲 key。 */
    const debrisCloud = new Map();
    const extraObjects = [];
    cloudResults.forEach((result, i) => {
      const cloud = DEBRIS_CLOUDS[i];
      if (result.status !== 'fulfilled') {
        this.logger.warn(
          { group: cloud.celestrakGroup, err: result.reason?.message },
          '碎片雲抓取失敗，本輪不納入',
        );
        return;
      }
      for (const obj of result.value.data) {
        if (debrisCloud.has(obj.NORAD_CAT_ID)) continue;
        debrisCloud.set(obj.NORAD_CAT_ID, cloud.key);
        extraObjects.push(obj);
      }
    });

    // 星座名冊各自獨立，任何一個抓失敗都不該讓整個目錄建不起來。
    const tagged = CONSTELLATIONS.filter((c) => c.celestrakGroup);
    const rosters = await Promise.allSettled(
      tagged.map((c) => this.client.getGroup(c.celestrakGroup, { force })),
    );

    /** NORAD ID -> 星座 key。低 priority 值優先，避免 GNSS 衛星被泛用分組蓋掉。 */
    const membership = new Map();
    rosters.forEach((result, i) => {
      const meta = tagged[i];
      if (result.status !== 'fulfilled') {
        this.logger.warn(
          { group: meta.celestrakGroup, err: result.reason?.message },
          '星座名冊抓取失敗，該星座本輪不標記',
        );
        return;
      }
      for (const obj of result.value.data) {
        const existing = membership.get(obj.NORAD_CAT_ID);
        if (existing) {
          const existingMeta = CONSTELLATIONS.find((c) => c.key === existing);
          if (existingMeta && existingMeta.priority <= meta.priority) continue;
        }
        membership.set(obj.NORAD_CAT_ID, meta.key);
      }
    });

    // SATCAT 提供 GP 根數沒有的身分資料。抓不到時整個平台仍可運作，
    // 只是少了國別與發射資訊，所以失敗不阻斷目錄建立。
    let satcat = new Map();
    try {
      const result = await this.client.getSatcat({ force });
      satcat = new Map(result.data.map((r) => [r.id, r]));
      this.logger.info({ entries: satcat.size }, 'SATCAT 詮釋資料載入完成');
    } catch (err) {
      this.logger.warn({ err: err.message }, 'SATCAT 抓取失敗，本輪不附加詮釋資料');
    }

    const prefixRules = CONSTELLATIONS.filter((c) => c.namePrefix);
    const counts = Object.create(null);
    const regimeCounts = Object.create(null);
    const typeCounts = Object.create(null);
    const ownerCounts = Object.create(null);

    const satellites = [];
    const seenNorad = new Set();
    const cloudCounts = Object.create(null);
    let rejected = 0;
    let enriched = 0;
    let duplicates = 0;

    // 碎片雲分組與 `active` 之間可能重疊（例如母體衛星本身），以 NORAD 編號去重。
    for (const obj of [...master.data, ...extraObjects]) {
      // 缺少任何一項就無法建構 SGP4 記錄，與其讓前端在傳播時炸掉，不如在這裡濾掉。
      if (
        obj.NORAD_CAT_ID == null ||
        !obj.EPOCH ||
        !Number.isFinite(obj.MEAN_MOTION) ||
        !Number.isFinite(obj.ECCENTRICITY) ||
        !Number.isFinite(obj.INCLINATION)
      ) {
        rejected += 1;
        continue;
      }

      if (seenNorad.has(obj.NORAD_CAT_ID)) {
        duplicates += 1;
        continue;
      }
      seenNorad.add(obj.NORAD_CAT_ID);

      const name = obj.OBJECT_NAME || `NORAD ${obj.NORAD_CAT_ID}`;
      const upper = name.toUpperCase();

      let constellation = membership.get(obj.NORAD_CAT_ID) || null;
      if (!constellation) {
        const hit = prefixRules.find((c) => upper.startsWith(c.namePrefix));
        if (hit) constellation = hit.key;
      }

      const meta = satcat.get(obj.NORAD_CAT_ID);
      if (meta) enriched += 1;

      // SATCAT 的 OBJECT_TYPE 是官方分類，優先採用；
      // 查無資料時才退回依名稱慣例的推斷。
      const objectType =
        (meta && SATCAT_TYPE_MAP[meta.type]) || classifyObjectType(name);
      const regime = classifyRegime(obj.MEAN_MOTION, obj.ECCENTRICITY);
      const owner = meta?.owner || null;
      const cloud = debrisCloud.get(obj.NORAD_CAT_ID) ?? null;

      if (cloud) cloudCounts[cloud] = (cloudCounts[cloud] || 0) + 1;
      if (constellation) counts[constellation] = (counts[constellation] || 0) + 1;
      regimeCounts[regime] = (regimeCounts[regime] || 0) + 1;
      typeCounts[objectType] = (typeCounts[objectType] || 0) + 1;
      if (owner) ownerCounts[owner] = (ownerCounts[owner] || 0) + 1;

      satellites.push({
        // --- SGP4 必要欄位，原樣傳給前端的 json2satrec ---
        OBJECT_NAME: name,
        OBJECT_ID: obj.OBJECT_ID,
        EPOCH: obj.EPOCH,
        MEAN_MOTION: obj.MEAN_MOTION,
        ECCENTRICITY: obj.ECCENTRICITY,
        INCLINATION: obj.INCLINATION,
        RA_OF_ASC_NODE: obj.RA_OF_ASC_NODE,
        ARG_OF_PERICENTER: obj.ARG_OF_PERICENTER,
        MEAN_ANOMALY: obj.MEAN_ANOMALY,
        EPHEMERIS_TYPE: obj.EPHEMERIS_TYPE,
        CLASSIFICATION_TYPE: obj.CLASSIFICATION_TYPE,
        NORAD_CAT_ID: obj.NORAD_CAT_ID,
        ELEMENT_SET_NO: obj.ELEMENT_SET_NO,
        REV_AT_EPOCH: obj.REV_AT_EPOCH,
        BSTAR: obj.BSTAR,
        MEAN_MOTION_DOT: obj.MEAN_MOTION_DOT,
        MEAN_MOTION_DDOT: obj.MEAN_MOTION_DDOT,
        // --- 本平台附加的分類標籤 ---
        constellation,
        objectType,
        regime,
        // --- SATCAT 詮釋資料（可能為空） ---
        owner,
        launchDate: meta?.launch || null,
        launchSite: meta?.site || null,
        // 雷達截面積，平方公尺。SATCAT 對多數物件並未公開此值。
        rcs: meta?.rcs ?? null,
        // 所屬的碎片雲，見 DEBRIS_CLOUDS。
        debrisCloud: cloud,
        // 與其他物件共用同一組根數時的群組編號，見 assignCoLocationGroups()。
        coLocationGroup: null,
      });
    }

    const coLocated = assignCoLocationGroups(satellites);

    const snapshot = {
      generatedAt: new Date().toISOString(),
      epochSource: new Date(master.fetchedAt).toISOString(),
      source: master.source,
      count: satellites.length,
      rejected,
      duplicates,
      enriched,
      cloudCounts,
      coLocatedGroups: coLocated.groups,
      coLocatedObjects: coLocated.objects,
      counts,
      regimeCounts,
      typeCounts,
      ownerCounts,
      satellites,
    };

    this.logger.info(
      {
        count: satellites.length,
        rejected,
        duplicates,
        enriched,
        debris: Object.values(cloudCounts).reduce((a, b) => a + b, 0),
        tookMs: Date.now() - started,
        source: master.source,
      },
      '軌道目錄建立完成',
    );

    return snapshot;
  }
}
