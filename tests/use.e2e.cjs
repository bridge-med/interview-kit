// 質問の中身・欄の読みやすさ・100件の比較と印刷を、実際の画面操作で確かめる。実行: node tests/use.e2e.cjs
// HTML=別の版の index.html を指定すると、その版で同じ確認をする
const chromium = require('playwright')[process.env.BROWSER || 'chromium'];
const { readFileSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const html = readFileSync(process.env.HTML || path.join(__dirname, '..', 'index.html'), 'utf8');
const URL_ = 'http://interviewkit.test/';
let browser;
async function open(width = 390) {
  const ctx = await browser.newContext({ timezoneId: 'Asia/Tokyo', viewport: { width, height: 844 } });
  await ctx.route('**/*', r => r.request().url() === URL_ ? r.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }) : r.abort());
  const page = await ctx.newPage();
  page.setDefaultTimeout(4000);
  page.on('dialog', d => d.accept());
  await page.goto(URL_);
  return page;
}

const cases = {
  '用意した質問に、候補者本人の家族の話に聞こえるものがない': async () => {
    const page = await open();
    const all = await page.evaluate(() => JOB_CATEGORIES.flatMap(c => LEVEL_TYPES.flatMap(l => buildQuestions(c.id, l.id, true))));
    assert.equal(all.length, 6 * 4 * 12);
    // 厚生労働省「採用選考時に配慮すべき事項」の (a)(b) に当たる語。家族は、担当する利用者の家族と分かる書き方だけを許す
    for (const q of new Set(all)) {
      assert.doesNotMatch(q, /本籍|出生地|出身地|実家|兄弟|両親|お子さん|結婚|出産|妊娠|宗教|信条|支持政党|尊敬する|愛読書|新聞|労働組合|持病|既往/, q);
      if (/家族/.test(q)) assert.match(q, /利用者のご家族|患者のご家族/, q);
    }
  },
  'スマートフォンでも、質問の全文が切れずに読める': async () => {
    const page = await open(390);
    await page.evaluate(() => { if (!getCurrent()) newCandidate(); setCategory('nursing'); });
    const cut = await page.$$eval('.tmpl-q-text', els => els.filter(e => e.scrollHeight > e.clientHeight + 1).map(e => e.value));
    assert.deepEqual(cut, []);
  },
  'スマートフォンで、設計・対話・評価の切り替えが 44px 以上ある': async () => {
    const page = await open(390);
    await page.evaluate(() => { if (!getCurrent()) newCandidate(); });
    const h = await page.$$eval('.chapter-tab', els => els.map(e => e.getBoundingClientRect().height));
    assert.equal(h.length, 3);
    assert.ok(h.every(v => v >= 44), h.join());
  },
  '入力欄の名前が、読み上げで分かる': async () => {
    const page = await open(1280);
    await page.evaluate(() => { if (!getCurrent()) newCandidate(); });
    for (const name of ['候補者氏名', '応募ポジション', '面接日', '面接官名']) assert.equal(await page.getByLabel(name, { exact: true }).count(), 1, name);
  },
  '採点していない項目があるとき、合計だけを出さず、残りの数を言う': async () => {
    const page = await open(1280);
    await page.evaluate(() => { if (!getCurrent()) newCandidate(); setScore('skill', 4); setChapter(3); });
    assert.match(await page.textContent('.score-total'), /未採点が4項目あります/);
  },
  '画面の文字が 12px より小さくならない': async () => {
    const page = await open(390);
    await page.evaluate(() => { if (!getCurrent()) newCandidate(); });
    for (const n of [1, 2, 3]) {
      await page.evaluate(x => setChapter(x), n);
      const small = await page.evaluate(() => { const out = new Set(), w = document.createTreeWalker(document.querySelector('.app'), NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode())) { const e = t.parentElement; if (t.textContent.trim() && e.getBoundingClientRect().height && parseFloat(getComputedStyle(e).fontSize) < 12) out.add(t.textContent.trim().slice(0, 20)); } return [...out]; });
      assert.deepEqual(small, [], `${n}章`);
    }
  },
  '100人分の記録でも、比較の画面が開き、横にはみ出さない': async () => {
    const page = await open(390);
    await page.evaluate(() => {
      const list = Array.from({ length: 100 }, (_, i) => { const c = makeBlankCandidate(); c.name = '架空 候補' + (i + 1); c.position = i % 2 ? '看護部' : 'リハビリ部'; c.interviewerName = '架空 主任'; c.scores = { skill: 1 + i % 5, culture: 3, reproducibility: 2, resilience: 4, relationship: 1 + i % 4 }; c.questions[0].fact = '架空の事実 ' + i; return c; });
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ candidates: list, currentId: list[0].id }));
    });
    await page.reload();
    const t = Date.now();
    await page.evaluate(() => showCompare());
    assert.ok(Date.now() - t < 1500, `${Date.now() - t}ms`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    assert.match(await page.textContent('#main'), /架空 候補100/);
  },
};

(async () => {
  browser = await chromium.launch();
  let failed = 0;
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); console.log('ok   ' + name); }
    catch (e) { failed++; console.log('NG   ' + name + ': ' + e.message.split('\n').slice(0, 2).join(' ')); }
    for (const c of browser.contexts()) await c.close();
  }
  await browser.close();
  console.log(`${Object.keys(cases).length - failed}/${Object.keys(cases).length}`);
  process.exitCode = failed ? 1 : 0;
})();
