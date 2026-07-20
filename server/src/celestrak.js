import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';

const CELESTRAK_BASE = 'https://celestrak.org/NORAD/elements/gp.php';
const CELESTRAK_SATCAT = 'https://celestrak.org/pub/satcat.csv';

/**
 * CelesTrak 明確要求用戶端至少快取兩小時再重新抓取，否則會被封鎖。
 * 這裡取三小時留一點餘裕 —— TLE 的更新頻率本來就遠低於此。
 */
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;

/** 抓取失敗時，願意端出多舊的快取。軌道資料放一天仍有參考價值，總比整個平台空白好。 */
const STALE_FALLBACK_MS = 24 * 60 * 60 * 1000;

const USER_AGENT = 'satellite-scada/1.0 (orbital monitoring platform; contact: operator)';

export class CelestrakClient {
  constructor({ cacheDir, logger }) {
    this.cacheDir = cacheDir;
    this.logger = logger;
    /** 同一分組的併發請求共用一次網路抓取，避免開機瞬間打出重複流量。 */
    this.inflight = new Map();
  }

  async init() {
    await mkdir(this.cacheDir, { recursive: true });
  }

  cachePath(group) {
    // 分組名來自我們自己的白名單，但仍然過濾一次避免路徑穿越。
    const safe = group.replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.cacheDir, `${safe}.json`);
  }

  async readCache(group) {
    const file = this.cachePath(group);
    try {
      const [raw, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      return { data: JSON.parse(raw), fetchedAt: info.mtimeMs };
    } catch {
      return null;
    }
  }

  async writeCache(group, data) {
    // 先寫暫存檔再改名，避免抓取中斷留下半截 JSON 讓下次啟動解析失敗。
    const file = this.cachePath(group);
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(data), 'utf8');
    const { rename } = await import('node:fs/promises');
    await rename(tmp, file);
  }

  /**
   * 帶快取的抓取。所有外部資料源共用同一套時效、退回與併發合併策略，
   * 差別只在於如何取得與解析內容。
   *
   * @param {string} key 快取鍵，同時決定快取檔名
   * @param {() => Promise<unknown[]>} fetcher 實際抓取並解析成陣列的函式
   */
  async getCached(key, fetcher, { force = false } = {}) {
    const cached = await this.readCache(key);
    const age = cached ? Date.now() - cached.fetchedAt : Infinity;

    if (cached && !force && age < CACHE_TTL_MS) {
      return { data: cached.data, fetchedAt: cached.fetchedAt, source: 'cache' };
    }

    if (this.inflight.has(key)) return this.inflight.get(key);

    const task = (async () => {
      try {
        const data = await fetcher();
        if (!Array.isArray(data)) throw new Error('資料來源回應格式非陣列');
        // 速率限制或維護期間，CelesTrak 會回一個空陣列而不是錯誤碼。
        if (data.length === 0) throw new Error('資料來源回應空資料集');

        await this.writeCache(key, data);
        return { data, fetchedAt: Date.now(), source: 'network' };
      } catch (err) {
        if (cached && age < STALE_FALLBACK_MS) {
          this.logger.warn(
            { key, err: err.message, ageMinutes: Math.round(age / 60000) },
            '抓取失敗，改用過期快取',
          );
          return { data: cached.data, fetchedAt: cached.fetchedAt, source: 'stale-cache' };
        }
        throw err;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, task);
    return task;
  }

  /** 取得某個 CelesTrak 分組的 GP (OMM) 軌道根數。 */
  async getGroup(group, options = {}) {
    return this.getCached(
      group,
      async () => {
        const url = `${CELESTRAK_BASE}?GROUP=${encodeURIComponent(group)}&FORMAT=json`;
        this.logger.info({ group }, '向 CelesTrak 抓取軌道資料');
        const res = await this.request(url, 'application/json');
        return res.json();
      },
      options,
    );
  }

  /**
   * 取得 SATCAT 衛星目錄的詮釋資料（國別、發射日期與場地、雷達截面積、物件類型）。
   * 這份資料 GP 根數裡沒有，卻是判讀衛星身分不可或缺的部分。
   */
  async getSatcat(options = {}) {
    return this.getCached(
      'satcat',
      async () => {
        this.logger.info('向 CelesTrak 抓取 SATCAT 詮釋資料');
        // SATCAT 是靜態檔案，伺服器對指名 text/csv 的 Accept 會回 406。
        const res = await this.request(CELESTRAK_SATCAT, '*/*');
        return parseSatcatCsv(await res.text());
      },
      options,
    );
  }

  async request(url, accept) {
    const res = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: accept },
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) throw new Error(`資料來源回應 HTTP ${res.status}`);
    return res;
  }
}

/**
 * 解析 SATCAT 的 CSV。
 *
 * 只留下本平台實際會用到的欄位 —— 完整檔案有近七萬列、涵蓋所有曾經編目的
 * 物件（含已再入者），全部保留會讓快取與記憶體佔用增加數倍卻毫無用處。
 */
export function parseSatcatCsv(text) {
  const lines = text.split('\n');
  if (lines.length < 2) throw new Error('SATCAT 內容過短');

  const header = lines[0].trim().split(',');
  const col = (name) => header.indexOf(name);

  const iNorad = col('NORAD_CAT_ID');
  const iType = col('OBJECT_TYPE');
  const iOwner = col('OWNER');
  const iLaunch = col('LAUNCH_DATE');
  const iSite = col('LAUNCH_SITE');
  const iDecay = col('DECAY_DATE');
  const iRcs = col('RCS');

  if (iNorad < 0 || iOwner < 0) throw new Error('SATCAT 欄位結構與預期不符');

  const out = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const f = line.split(',');
    // 已再入的物件不會出現在軌道目錄裡，沒有保留的必要。
    if (f[iDecay]) continue;

    const norad = Number(f[iNorad]);
    if (!Number.isFinite(norad)) continue;

    out.push({
      id: norad,
      type: f[iType] || '',
      owner: f[iOwner] || '',
      launch: f[iLaunch] || '',
      site: f[iSite] || '',
      rcs: f[iRcs] ? Number(f[iRcs]) : null,
    });
  }
  return out;
}
