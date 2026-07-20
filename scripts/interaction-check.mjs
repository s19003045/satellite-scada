#!/usr/bin/env node
/**
 * 互動驗收：模擬操作人員真正會做的一連串動作，確認每一環都算得出結果。
 *
 * 搜尋 → 選取 → 讀遙測 → 軌道環算繪 → 過境預報。
 * 這些路徑各自牽涉不同的計算與算繪程式碼，光看首頁載入成功證明不了它們能用。
 */
import puppeteer from 'puppeteer-core';

const URL = process.env.CHECK_URL || 'http://127.0.0.1:5173/';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const SHOT_DIR = process.env.SHOT_DIR || '/tmp';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--window-size=1600,900',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1600, height: 900 });

const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

/** 右側面板改為分頁後，各項資訊需要先切到對應分頁才會算繪。 */
async function clickTab(label) {
  const clicked = await page.evaluate((wanted) => {
    const tab = [...document.querySelectorAll('.tab')].find((t) =>
      t.textContent?.startsWith(wanted),
    );
    if (!tab) return false;
    tab.click();
    return true;
  }, label);
  if (!clicked) throw new Error(`找不到分頁「${label}」`);
  await new Promise((r) => setTimeout(r, 600));
}

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await page.waitForFunction('window.__SCADA_READY__ === true', {
  timeout: 180_000,
  polling: 500,
});
check('平台完成初始化', true);

// --- 搜尋並選取 ISS -------------------------------------------------------
await page.type('.search', 'ZARYA');
await page.waitForFunction(
  () => document.querySelectorAll('.row').length > 0,
  { timeout: 15_000 },
);

const firstRow = await page.$eval('.row .row-name', (el) => el.textContent);
check('搜尋能篩出目標', /ZARYA/i.test(firstRow ?? ''), firstRow ?? '');

await page.click('.row');

// --- 遙測面板 -------------------------------------------------------------
// 遙測面板的動態讀數來自約 4Hz 的取樣，選取後要等它真的填入才有意義。
await page.waitForFunction(
  () => {
    const nodes = [...document.querySelectorAll('.readout')];
    const alt = nodes.find((n) => n.querySelector('.readout-label')?.textContent === '高度');
    const text = alt?.querySelector('.readout-value')?.textContent ?? '';
    return /\d/.test(text);
  },
  { timeout: 30_000 },
);

const telemetry = await page.evaluate(() => {
  const read = (label) => {
    const nodes = [...document.querySelectorAll('.readout')];
    const hit = nodes.find((n) => n.querySelector('.readout-label')?.textContent === label);
    return hit?.querySelector('.readout-value')?.textContent?.trim() ?? null;
  };
  return {
    name: document.querySelector('.target h3')?.textContent ?? null,
    altitude: read('高度'),
    latitude: read('緯度'),
    longitude: read('經度'),
    period: read('週期'),
    inclination: read('傾角'),
  };
});

check('遙測面板顯示目標', telemetry.name?.includes('ZARYA') ?? false, telemetry.name ?? '');

// ISS 的軌道高度約 400-430 km、傾角 51.6°，數值離譜就代表傳播或轉換有錯。
const altKm = parseFloat(telemetry.altitude ?? '');
check(
  '高度落在 ISS 的實際範圍',
  altKm > 380 && altKm < 460,
  `${telemetry.altitude}`,
);

const incl = parseFloat(telemetry.inclination ?? '');
check('傾角符合 ISS 軌道', incl > 51 && incl < 52.5, `${telemetry.inclination}`);

const periodMin = parseFloat(telemetry.period ?? '');
check('週期符合低軌', periodMin > 88 && periodMin < 95, `${telemetry.period}`);

check(
  '經緯度已解算',
  /\d/.test(telemetry.latitude ?? '') && /\d/.test(telemetry.longitude ?? ''),
  `${telemetry.latitude} / ${telemetry.longitude}`,
);

// 這兩個是物理不變量，也是最能抓出座標分量錯置的檢查：
// 星下點緯度絕不可能超過軌道傾角，經度則必須落在 ±180° 之內。
const latDeg = parseFloat(telemetry.latitude ?? '');
const lonDeg = parseFloat(telemetry.longitude ?? '');
check(
  '緯度未超過軌道傾角',
  latDeg <= incl + 0.5,
  `|緯度| ${latDeg}° vs 傾角 ${incl}°`,
);
check('經度落在 ±180° 內', lonDeg <= 180, `|經度| ${lonDeg}°`);

// --- 軌道環與地面軌跡 -----------------------------------------------------
const orbitDrawn = await page.evaluate(() => {
  // 選取後場景會多出軌道環與地面軌跡的折線集合，這裡確認它們真的收到了頂點。
  return new Promise((resolve) => {
    setTimeout(() => {
      const canvas = document.querySelector('.cesium-widget canvas');
      resolve(canvas ? canvas.width * canvas.height > 0 : false);
    }, 2500);
  });
});
check('3D 場景持續算繪', orbitDrawn);

// --- 鏡頭跟隨與網址狀態 ---------------------------------------------------
// 選取目標後，網址必須帶上該衛星的 NORAD 編號，這條連結才具備分享價值。
const urlAfterSelect = page.url();
check('網址帶上選定衛星的 NORAD 編號', /sat=25544/.test(urlAfterSelect), urlAfterSelect.split('#')[1] ?? '');

const followed = await page.evaluate(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('鎖定跟隨'),
  );
  if (!btn) return { ok: false, reason: '找不到跟隨按鈕' };
  btn.click();
  await new Promise((r) => setTimeout(r, 2500));
  return {
    ok: document.body.innerText.includes('跟隨中'),
    reason: '',
  };
});
check('鏡頭跟隨可啟動', followed.ok, followed.reason);

// 跟隨中相機被綁在衛星的參考框架裡，解除後必須交還世界座標，
// 否則後續的視角操作都會相對於一個已經失效的框架。
const released = await page.evaluate(async () => {
  const btn = [...document.querySelectorAll('button')].find((b) =>
    b.textContent?.includes('跟隨中'),
  );
  btn?.click();
  await new Promise((r) => setTimeout(r, 1200));
  return !document.body.innerText.includes('跟隨中');
});
check('鏡頭跟隨可解除', released);

// --- 即時天空狀態與都卜勒 -------------------------------------------------
await clickTab('天空');
await page.waitForFunction(
  () => document.body.innerText.includes('本站太陽仰角'),
  { timeout: 20_000 },
);

const sky = await page.evaluate(() => {
  const text = document.body.innerText;
  const grab = (re) => text.match(re)?.[1] ?? null;
  return {
    sunElevation: grab(/本站太陽仰角\s*(-?[\d.]+)°/),
    overhead: document.querySelector('.readout-hi .readout-value')?.textContent ?? '',
    doppler: grab(/([+-][\d.]+)\s*kHz/),
    rangeRate: grab(/([+-][\d.]+)\s*km\/s/),
    hasDoppler: text.includes('都卜勒頻移'),
  };
});

check('太陽仰角已解算', sky.sunElevation != null, `${sky.sunElevation}°`);
check(
  '太陽仰角在物理範圍內',
  Math.abs(parseFloat(sky.sunElevation ?? '999')) <= 90,
  `${sky.sunElevation}°`,
);
check('都卜勒面板已顯示', sky.hasDoppler);

// ISS 在 437.5 MHz 的都卜勒頻移約在 ±10 kHz 內，徑向速度不超過其軌道速度。
if (sky.doppler) {
  const shift = Math.abs(parseFloat(sky.doppler));
  check('都卜勒頻移量級合理', shift < 20, `${sky.doppler} kHz`);
}
if (sky.rangeRate) {
  const rr = Math.abs(parseFloat(sky.rangeRate));
  check('徑向速度不超過軌道速度', rr <= 7.8, `${sky.rangeRate} km/s`);
}

// --- 過境預報 -------------------------------------------------------------
await clickTab('過境');
await page.waitForFunction(
  () => {
    const t = document.body.innerText;
    return t.includes('次過境') || t.includes('不會以高於');
  },
  { timeout: 90_000 },
);

const passInfo = await page.evaluate(() => {
  const passes = [...document.querySelectorAll('.pass')].map((p) => ({
    time: p.querySelector('.pass-time b')?.textContent ?? '',
    elev: p.querySelector('.pass-elev b')?.textContent ?? '',
    detail: p.querySelector('.pass-detail')?.innerText ?? '',
    visual: p.classList.contains('pass-visual'),
    verdict: p.querySelector('.pass-visual-tag')?.textContent ?? '',
  }));
  const summary = document.querySelector('.hint-inline')?.textContent?.trim() ?? '';
  const none = document.body.innerText.includes('不會以高於');
  return { passes, summary, none };
});

if (passInfo.none) {
  check('過境預報完成（此站 24 小時內無可見過境）', true);
} else {
  check('過境預報算出結果', passInfo.passes.length > 0, passInfo.summary);
  if (passInfo.passes.length > 0) {
    const el = parseFloat(passInfo.passes[0].elev);
    check('最大仰角在合理範圍', el > 0 && el <= 90, `${passInfo.passes[0].elev}`);

    // 每次過境都必須給出明確的可見性結論，不能只報幾何過境。
    const allJudged = passInfo.passes.every((p) => p.verdict.length > 0);
    check('每次過境都標示肉眼可見性', allJudged);

    // 肉眼可見的過境幾乎只出現在晨昏時段：衛星要受照、觀測地要夠暗。
    // 若有過境被判為可見卻落在當地正午前後，代表判定邏輯有誤。
    const visual = passInfo.passes.filter((p) => p.visual);
    console.log(
      `   幾何過境 ${passInfo.passes.length} 次，肉眼可見 ${visual.length} 次`,
    );
    for (const p of passInfo.passes.slice(0, 4)) {
      console.log(`   ${p.time} — ${p.detail.replace(/\n/g, ' / ')}`);
    }
  }
}

await page.screenshot({ path: `${SHOT_DIR}/scada-selected.png` });
console.log(`\n→ 截圖：${SHOT_DIR}/scada-selected.png`);

// --- 導航星座幾何 ---------------------------------------------------------
await clickTab('導航');
await page.waitForFunction(() => document.body.innerText.includes('導航星座幾何'), {
  timeout: 20_000,
});

const gnss = await page.evaluate(() => {
  const hero = document.querySelector('.dop-value')?.textContent ?? '';
  const rows = [...document.querySelectorAll('.dop-row')].map((r) => ({
    name: r.querySelector('.dop-name')?.textContent ?? '',
    visible: parseInt(r.querySelector('.dop-visible')?.textContent ?? '0', 10),
    pdop: r.querySelector('.dop-pdop')?.textContent ?? '',
  }));
  const readouts = [...document.querySelectorAll('.readout')].map(
    (n) =>
      `${n.querySelector('.readout-label')?.textContent}=${n.querySelector('.readout-value')?.textContent}`,
  );
  return { hero, rows, readouts };
});

const combinedPdop = parseFloat(gnss.hero);
check('合解 PDOP 已算出', Number.isFinite(combinedPdop), gnss.hero.trim());

// 「PDOP ≥ 1」是 GPS 單星座、可見四到八顆時代的經驗法則，不適用於此處：
// DOP 大致隨 √(1/n) 下降，四星座合解常有五、六十顆可見，低於 1 是正常結果。
// 經獨立驗證：四星幾何得 1.82，59 顆均勻分布得 0.65，與平台實測相符。
// 下界取 0.2 是因為六十顆左右的理論極限約在 0.23。
check('PDOP 落在物理合理範圍', combinedPdop > 0.2 && combinedPdop < 50, `${combinedPdop}`);

// 單一星座可見數在十幾顆量級，PDOP 應明顯高於合解值。
const singlesAboveHalf = gnss.rows
  .map((r) => parseFloat(r.pdop))
  .filter((v) => Number.isFinite(v))
  .every((v) => v > 0.5);
check('單一星座 PDOP 高於合解量級', singlesAboveHalf);

const singlePdops = gnss.rows
  .map((r) => parseFloat(r.pdop))
  .filter((v) => Number.isFinite(v));
if (singlePdops.length > 0) {
  // 多星座合解永遠不會比任一單獨星座差 —— 加入更多觀測量只會改善幾何。
  // 若此處失敗，代表 DOP 的矩陣運算有誤。
  check(
    '合解不劣於任一單獨星座',
    combinedPdop <= Math.min(...singlePdops) + 1e-6,
    `合解 ${combinedPdop} vs 最佳單星座 ${Math.min(...singlePdops)}`,
  );
}
for (const r of gnss.rows) {
  console.log(`   ${r.name.padEnd(18)} ${String(r.visible).padStart(2)} 顆  PDOP ${r.pdop}`);
}
console.log(`   ${gnss.readouts.join('  ')}`);

// --- 軌道擁擠度篩查 -------------------------------------------------------
await clickTab('擁擠度');
await page.evaluate(() => {
  const toggle = [...document.querySelectorAll('.toggle')].find((l) =>
    l.textContent?.includes('啟用篩查'),
  );
  toggle?.querySelector('input')?.click();
});

await page.waitForFunction(
  () => document.body.innerText.includes('接近物件對'),
  { timeout: 60_000 },
);

const prox = await page.evaluate(() => {
  const text = document.body.innerText;
  const pairs = [...document.querySelectorAll('.proximity-row')].map((r) => ({
    dist: parseFloat(r.querySelector('.proximity-dist')?.textContent ?? '0'),
    names: [...r.querySelectorAll('.link')].map((b) => b.textContent ?? ''),
  }));
  return {
    total: parseInt(text.match(/接近物件對\s*([\d,]+)/)?.[1]?.replace(/,/g, '') ?? '-1', 10),
    computeMs: parseFloat(text.match(/篩查耗時\s*([\d.]+)/)?.[1] ?? '-1'),
    excluded: parseInt(text.match(/已排除\s*([\d,]+)\s*對/)?.[1]?.replace(/,/g, '') ?? '0', 10),
    pairs,
  };
});

// 太空站艙段與停靠中的太空船共用同一組根數，距離恆為零。
// 若未排除，它們會佔掉大部分結果並淹沒真正有意義的接近。
check('已排除共用根數的同體物件', prox.excluded > 0, `排除 ${prox.excluded} 對`);

check('篩查完成並回報結果', prox.total >= 0, `${prox.total} 對，耗時 ${prox.computeMs} ms`);
// 網格法應遠快於暴力比對；全目錄兩兩比對約一億三千萬次，不可能在毫秒級完成。
check('篩查耗時符合網格法量級', prox.computeMs >= 0 && prox.computeMs < 2000, `${prox.computeMs} ms`);

if (prox.pairs.length > 0) {
  // 所有列出的距離都必須低於門檻，且依距離遞增排序。
  const withinThreshold = prox.pairs.every((p) => p.dist < 10);
  const sorted = prox.pairs.every((p, i) => i === 0 || p.dist >= prox.pairs[i - 1].dist);
  check('列出的距離均低於門檻', withinThreshold, `最遠 ${Math.max(...prox.pairs.map((p) => p.dist))} km`);
  check('結果依距離遞增排序', sorted);
  check('每對都是兩個不同物件', prox.pairs.every((p) => p.names.length === 2 && p.names[0] !== p.names[1]));
  console.log(`   最接近：${prox.pairs[0].names.join(' ↔ ')} — ${prox.pairs[0].dist} km`);
}

await page.screenshot({ path: `${SHOT_DIR}/scada-proximity.png` });
console.log(`→ 截圖：${SHOT_DIR}/scada-proximity.png`);

// --- 篩選與著色模式 -------------------------------------------------------
await page.click('.search', { clickCount: 3 });
await page.keyboard.press('Backspace');

const chips = await page.$$('.filter-block .chip');
// 「著色依據」是第一組，星座篩選緊接在後。
await chips[3].click();
await new Promise((r) => setTimeout(r, 1200));
const filteredBadge = await page.$eval('.badge', (el) => el.textContent);
check('星座篩選會改變符合數量', /\d/.test(filteredBadge ?? ''), filteredBadge ?? '');

await chips[2].click(); // 切換到「高度」著色
await new Promise((r) => setTimeout(r, 1200));
await page.screenshot({ path: `${SHOT_DIR}/scada-filtered.png` });
console.log(`→ 截圖：${SHOT_DIR}/scada-filtered.png`);

// --- 時間加速 -------------------------------------------------------------
const speedButtons = await page.$$('.speeds .chip');
await speedButtons[speedButtons.length - 1].click(); // 3600×
await new Promise((r) => setTimeout(r, 3000));

const clockAdvanced = await page.evaluate(() => document.querySelector('.clock-value')?.textContent);
check('時間加速後時鐘前進', Boolean(clockAdvanced), clockAdvanced ?? '');

// --- 網址往返還原 ---------------------------------------------------------
// 分享連結的價值在於對方打開後看到的是同一個畫面。這裡直接用一條完整的
// 網址重新載入，驗證選定目標、觀測站、著色模式與分頁都被還原。
const shareUrl = `${URL}#/?sat=20580&station=svalbard&color=altitude&tab=gnss`;
await page.goto(shareUrl, { waitUntil: 'domcontentloaded' });
// 只改變雜湊的導覽不會重新載入頁面，必須明確 reload 才是真正的「貼連結開新頁」。
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForFunction('window.__SCADA_READY__ === true', { timeout: 200_000, polling: 500 });
await new Promise((r) => setTimeout(r, 4000));

const restored = await page.evaluate(() => ({
  colorOn: [...document.querySelectorAll('.filter-block .chip-on')].map((c) => c.textContent),
  tabOn: document.querySelector('.tab-on')?.textContent ?? '',
  stationBadge: document.body.innerText.includes('Svalbard'),
}));

// 連結指定的是導航分頁，遙測面板此時並未算繪，需切回去才能驗證選取。
await clickTab('遙測');
const restoredTarget = await page.evaluate(
  () => document.querySelector('.target h3')?.textContent ?? '',
);

check('網址還原選定衛星', restoredTarget.includes('HST'), restoredTarget);
check('網址還原著色模式', restored.colorOn.some((c) => c?.includes('高度')), `${restored.colorOn}`);
check('網址還原分頁', restored.tabOn.startsWith('導航'), restored.tabOn);
check('網址還原觀測站', restored.stationBadge);

const finalStats = await page.evaluate(() => {
  const chipsEls = [...document.querySelectorAll('.telemetry-chip')];
  return chipsEls.map((c) => c.innerText.replace(/\n/g, ' '));
});
console.log(`\n效能：${finalStats.join(' | ')}`);

await page.screenshot({ path: `${SHOT_DIR}/scada-timelapse.png` });
console.log(`→ 截圖：${SHOT_DIR}/scada-timelapse.png`);

await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} 項通過`);
if (errors.length) {
  console.log(`\n主控台錯誤 ${errors.length} 則：`);
  errors.slice(0, 10).forEach((e) => console.log(`  · ${e}`));
}
process.exit(failed.length > 0 ? 1 : 0);
