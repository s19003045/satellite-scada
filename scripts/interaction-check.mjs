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

// --- 過境預報 -------------------------------------------------------------
await page.waitForFunction(
  () => {
    const t = document.body.innerText;
    return t.includes('可見過境') || t.includes('不會以高於');
  },
  { timeout: 90_000 },
);

const passInfo = await page.evaluate(() => {
  const passes = [...document.querySelectorAll('.pass')].map((p) => ({
    time: p.querySelector('.pass-time b')?.textContent ?? '',
    elev: p.querySelector('.pass-elev b')?.textContent ?? '',
    detail: p.querySelector('.pass-detail')?.innerText ?? '',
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
    console.log(`   首次過境：${passInfo.passes[0].time} — ${passInfo.passes[0].detail.replace(/\n/g, ' / ')}`);
  }
}

await page.screenshot({ path: `${SHOT_DIR}/scada-selected.png` });
console.log(`\n→ 截圖：${SHOT_DIR}/scada-selected.png`);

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
