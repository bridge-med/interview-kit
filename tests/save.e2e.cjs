// 保存の失敗・別のタブ・壊れたデータを、実際の画面操作で確かめる。実行: node tests/save.e2e.cjs
// HTML=別の版の index.html を指定すると、その版で同じ確認をする
const chromium = require('playwright')[process.env.BROWSER || 'chromium'];
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const html = readFileSync(process.env.HTML || path.join(__dirname, '..', 'index.html'), 'utf8');
const URL_ = 'http://interviewkit.test/';
const KEY = 'bridge.interviewkit.v1';
const BREAK_WRITE = () => { window.__real = window.__real || Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); }; };
const FIX_WRITE = () => { Storage.prototype.setItem = window.__real; };

let browser;
async function open(ctx, init) {
  ctx = ctx || await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await ctx.route('**/*', r => r.request().url() === URL_ ? r.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }) : r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  if (init) await page.addInitScript(init);
  await page.goto(URL_);
  await page.evaluate(() => { window.__toasts = []; const t = document.getElementById('toast'); new MutationObserver(() => window.__toasts.push(t.textContent)).observe(t, { childList: true }); });
  return { page, ctx, errors };
}
const stored = page => page.evaluate(k => JSON.parse(localStorage.getItem(k) || 'null'), KEY);
const names = async page => ((await stored(page)) || { candidates: [] }).candidates.map(c => c.name).sort();
const toasts = page => page.evaluate(() => window.__toasts.join(' / '));
const bar = page => page.evaluate(() => { const el = document.getElementById('save-bar'); return el && !el.hidden ? el.textContent : ''; });
const addNamed = async (page, name) => { await page.click('.side button:has-text("新しい候補者")'); await page.fill('#f-name', name); };

const cases = {
  '途中から失敗: 入力は残り、知らせが出続け、やり直せる': async () => {
    const { page } = await open();
    await addNamed(page, '架空 一郎');
    await page.evaluate(BREAK_WRITE);
    await page.fill('#f-pos', '病棟看護師');
    assert.equal(await page.inputValue('#f-pos'), '病棟看護師');
    assert.match(await bar(page), /保存できていません/);
    assert.equal((await stored(page)).candidates.find(c => c.name).position, '');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#save-bar >> text=書き出して残す')]);
    assert.equal(JSON.parse(readFileSync(await dl.path(), 'utf8')).candidates[0].position, '病棟看護師');
    await page.evaluate(FIX_WRITE);
    await page.click('#save-bar >> text=もう一度保存する');
    assert.equal((await stored(page)).candidates.find(c => c.name).position, '病棟看護師');
    assert.equal(await bar(page), '');
  },
  '削除と読み込みは、保存できなければ成功と言わず、記録を変えない': async () => {
    const { page } = await open();
    await addNamed(page, '架空 一郎');
    await page.evaluate(BREAK_WRITE);
    await page.click('#main button:has-text("この候補者を削除")');
    assert.doesNotMatch(await toasts(page), /削除しました/);
    assert.equal(await page.inputValue('#f-name'), '架空 一郎');
    await page.setInputFiles('#import-file', { name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ candidates: [{ id: 'z1', name: '架空 二郎', memo: 'x' }] })) });
    await page.waitForTimeout(200);
    assert.doesNotMatch(await toasts(page), /追加 1件/);
    assert.equal(await page.locator('.cand-item:has-text("架空 二郎")').count(), 0);
  },
  '最初から保存に触れない: 画面は開き、残らないことを知らせる': async () => {
    const { page, errors } = await open(null, () => { Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }); });
    assert.deepEqual(errors, []);
    assert.match(await bar(page), /このブラウザでは保存できません/);
    await addNamed(page, '架空 一郎');
    assert.equal(await page.inputValue('#f-name'), '架空 一郎');
  },
  '2つのタブ: 片方の記録が消えない': async () => {
    const a = await open();
    const b = await open(a.ctx);
    await addNamed(a.page, '架空 一郎');
    await addNamed(b.page, '架空 二郎');
    await a.page.locator('.cand-item:has-text("架空 一郎")').click();
    await a.page.fill('#f-pos', '事務');
    assert.deepEqual((await names(a.page)).filter(Boolean), ['架空 一郎', '架空 二郎']);
    assert.equal(await b.page.locator('.cand-item:has-text("架空 一郎")').count(), 1);
  },
  '別のタブの保存で描き直しても、入力中の場所とカーソルは変わらない': async () => {
    const a = await open();
    await addNamed(a.page, '架空 一郎');
    const b = await open(a.ctx);
    await a.page.fill('#f-pos', '病棟看護師');
    await a.page.evaluate(() => document.getElementById('f-pos').setSelectionRange(2, 2));
    await addNamed(b.page, '架空 二郎');
    await a.page.waitForTimeout(200);
    await a.page.keyboard.type('X');
    assert.equal(await a.page.inputValue('#f-pos'), '病棟X看護師');
    assert.equal(await a.page.locator('.cand-item:has-text("架空 二郎")').count(), 1);
  },
  '面接官名が空の2人分を読み込んでも、確認を既定で進めて評価が消えない': async () => {
    const { page } = await open();
    const file = (skill, at) => ({ name: skill + '.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ candidates: [{ id: 's1', name: '架空 花子', scores: { skill }, updatedAt: at }] })) });
    for (const [n, at] of [[5, '1'], [1, '2']]) { await page.setInputFiles('#import-file', file(n, at)); await page.waitForTimeout(200); }
    assert.deepEqual((await stored(page)).candidates.filter(c => c.name).map(c => c.scores.skill).sort(), [1, 5]);
    // 同じシートから出た記録は、同じ候補者として1つの表に並ぶ
    assert.equal(await page.locator('.cmp').count(), 1);
    assert.equal(await page.locator('.cmp tbody tr').count(), 2);
  },
  '未保存の候補者を別のタブで直しても、やり直しで評価が消えない': async () => {
    const a = await open();
    await addNamed(a.page, '架空 花子');
    const b = await open(a.ctx);
    await a.page.evaluate(BREAK_WRITE);
    await a.page.evaluate(() => setChapter(3));
    await a.page.fill('#dec-memo', 'Aの所見');
    await b.page.locator('.cand-item:has-text("架空 花子")').click();
    await b.page.evaluate(() => setChapter(3));
    await b.page.fill('#dec-memo', 'Bの所見');
    await b.page.click('.sa-scale-btn >> nth=4');
    await a.page.waitForTimeout(200);
    await a.page.evaluate(FIX_WRITE);
    await a.page.click('#save-bar >> text=もう一度保存する');
    const list = (await stored(a.page)).candidates.filter(c => c.name);
    assert.deepEqual(list.map(c => [c.memo, c.scores.skill]).sort(), [['Aの所見', 0], ['Bの所見', 5]]);
    assert.equal(await a.page.inputValue('#dec-memo'), 'Aの所見');
    assert.match(await toasts(a.page), /2件に分けて残しました/);
    assert.equal(await b.page.locator('.cand-item:has-text("架空 花子")').count(), 2);
  },
  '面接官名が入った2件に分かれた記録は、書き出して同じ端末と空の端末へ戻しても2件のまま': async () => {
    const a = await open();
    await addNamed(a.page, '架空 花子');
    await a.page.fill('#f-interviewer', '部長');
    const b = await open(a.ctx);
    await a.page.evaluate(BREAK_WRITE);
    await a.page.evaluate(() => setChapter(3));
    await a.page.fill('#dec-memo', 'Aの所見');
    await b.page.locator('.cand-item:has-text("架空 花子")').click();
    await b.page.evaluate(() => setChapter(3));
    await b.page.fill('#dec-memo', 'Bの所見');
    await a.page.waitForTimeout(200);
    await a.page.evaluate(FIX_WRITE);
    await a.page.click('#save-bar >> text=もう一度保存する');
    const [dl] = await Promise.all([a.page.waitForEvent('download'), a.page.click('.side button:has-text("書き出し")')]);
    const file = { name: 'all.json', mimeType: 'application/json', buffer: readFileSync(await dl.path()) };
    const memos = async page => (await stored(page)).candidates.filter(c => c.name).map(c => c.memo).sort();
    const empty = await open();
    for (const page of [a.page, empty.page, empty.page]) {
      await page.setInputFiles('#import-file', file);
      await page.waitForTimeout(200);
      assert.deepEqual(await memos(page), ['Aの所見', 'Bの所見']);
    }
  },
  '壊れた保存データ: 形の違うJSONも控えを残し、画面は開く': async () => {
    for (const raw of ['{"candidates":', 'null', '{"candidates":"x"}', '{"candidates":[null,{"id":"a","name":"架空"}]}']) {
      const { page, errors, ctx } = await open();
      await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, raw]);
      await page.reload();
      assert.deepEqual(errors, [], raw);
      assert.equal(await page.evaluate(k => localStorage.getItem(k + '.bak'), KEY), raw, raw);
      assert.match(await bar(page), /読めませんでした/);
      await ctx.close();
    }
  },
  '控えを残せないときは上書きしない': async () => {
    const { page } = await open(null, () => {
      const set = Storage.prototype.setItem;
      if (!sessionStorage.getItem('seeded')) { set.call(localStorage, 'bridge.interviewkit.v1', '{"candidates":'); sessionStorage.setItem('seeded', '1'); }
      Storage.prototype.setItem = function (k, v) { if (k.includes('.bak')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); };
    });
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#save-bar >> text=元のデータを書き出す')]);
    assert.equal(readFileSync(await dl.path(), 'utf8'), '{"candidates":');
    await addNamed(page, '架空 一郎');
    assert.equal(await page.evaluate(k => localStorage.getItem(k), KEY), '{"candidates":');
    assert.match(await bar(page), /保存を止めています/);
  },
  '全データ削除: 消せないときは「削除しました」と言わない': async () => {
    const { page } = await open();
    await addNamed(page, '架空 一郎');
    await page.evaluate(() => { Storage.prototype.removeItem = function () { throw new DOMException('no', 'SecurityError'); }; });
    await page.click('.side button:has-text("全データ削除")');
    assert.doesNotMatch(await toasts(page), /全データを削除しました/);
    assert.deepEqual((await names(page)).filter(Boolean), ['架空 一郎']);
  },
};

(async () => {
  browser = await chromium.launch();
  let failed = 0;
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); console.log('ok   ' + name); }
    catch (e) { failed++; console.log('NG   ' + name + '\n     ' + e.message.split('\n')[0]); }
    for (const c of browser.contexts()) await c.close();
  }
  await browser.close();
  console.log(`${Object.keys(cases).length - failed}/${Object.keys(cases).length}`);
  process.exitCode = failed ? 1 : 0;
})();
