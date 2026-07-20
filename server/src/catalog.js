import { CONSTELLATIONS, classifyObjectType, classifyRegime } from './groups.js';

/**
 * 建立完整目錄：以 CelesTrak 的 `active` 分組為主名冊，
 * 再用各星座分組檔的 NORAD ID 名冊替每顆衛星貼上星座標籤。
 */
export class CatalogService {
  constructor({ client, logger }) {
    this.client = client;
    this.logger = logger;
    this.snapshot = null;
    this.building = null;
  }

  /** 回傳目前目錄；過期時於背景重建，呼叫端永遠不必等待第二次抓取。 */
  async get({ force = false } = {}) {
    if (this.snapshot && !force) return this.snapshot;
    if (this.building) return this.building;

    this.building = this.build({ force })
      .then((snap) => {
        this.snapshot = snap;
        return snap;
      })
      .finally(() => {
        this.building = null;
      });

    return this.building;
  }

  async build({ force }) {
    const started = Date.now();
    const master = await this.client.getGroup('active', { force });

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

    const prefixRules = CONSTELLATIONS.filter((c) => c.namePrefix);
    const counts = Object.create(null);
    const regimeCounts = Object.create(null);
    const typeCounts = Object.create(null);

    const satellites = [];
    let rejected = 0;

    for (const obj of master.data) {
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

      const name = obj.OBJECT_NAME || `NORAD ${obj.NORAD_CAT_ID}`;
      const upper = name.toUpperCase();

      let constellation = membership.get(obj.NORAD_CAT_ID) || null;
      if (!constellation) {
        const hit = prefixRules.find((c) => upper.startsWith(c.namePrefix));
        if (hit) constellation = hit.key;
      }

      const objectType = classifyObjectType(name);
      const regime = classifyRegime(obj.MEAN_MOTION, obj.ECCENTRICITY);

      if (constellation) counts[constellation] = (counts[constellation] || 0) + 1;
      regimeCounts[regime] = (regimeCounts[regime] || 0) + 1;
      typeCounts[objectType] = (typeCounts[objectType] || 0) + 1;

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
      });
    }

    const snapshot = {
      generatedAt: new Date().toISOString(),
      epochSource: new Date(master.fetchedAt).toISOString(),
      source: master.source,
      count: satellites.length,
      rejected,
      counts,
      regimeCounts,
      typeCounts,
      satellites,
    };

    this.logger.info(
      {
        count: satellites.length,
        rejected,
        tookMs: Date.now() - started,
        source: master.source,
      },
      '軌道目錄建立完成',
    );

    return snapshot;
  }
}
