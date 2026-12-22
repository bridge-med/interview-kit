// node --test tests/*.test.mjs  (index.html のスクリプトを取り出して、画面なしで読み込む)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('InterviewKit core'));

function load(stored) {
  const store = new Map(stored ? [['bridge.interviewkit.v1', stored]] : []);
  const el = () => ({ addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, scrollIntoView() {}, style: {}, set innerHTML(v) {}, set textContent(v) {} });
  const ctx = vm.createContext({
    console: { warn() {} },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: (i) => [...store.keys()][i], get length() { return store.size; } },
    document: { getElementById: el, querySelector: el, querySelectorAll: () => [], addEventListener() {}, body: {} },
    window: { addEventListener() {} },
    MutationObserver: class { observe() {} },
    setTimeout, clearTimeout,
  });
  vm.runInContext(src, ctx);
  return { run: (code) => JSON.parse(JSON.stringify(vm.runInContext(code, ctx) ?? null)), store };
}

test('v1.0 の保存データ(positionType)を読める', () => {
  const old = { candidates: [{ id: 'c1', name: '架空 太郎', positionType: 'pmi', questions: [{ q: 'Q', fact: 'F', impression: '' }], scores: {}, scoreEvidence: {}, mustHaves: ['', '', ''], biasChecks: [] }], currentId: 'c1' };
  const c = load(JSON.stringify(old)).run('state.candidates[0]');
  assert.equal(c.level, 'midlevel');
  assert.equal(c.pmiContext, true);
  assert.equal(c.questions[0].fact, 'F');
});

test('読めない保存データは控えを残す', () => {
  assert.equal(load('{broken').store.get('bridge.interviewkit.v1.bak'), '{broken');
});

test('読み込みは追加で、同じ記録は新しいほうを残す', () => {
  const r = load().run(`mergeCandidates([{id:'a',updatedAt:'2'},{id:'b',updatedAt:'1'}],[{id:'a',updatedAt:'1'},{id:'b',updatedAt:'3'},{id:'c',updatedAt:'1'}])`);
  assert.deepEqual([r.added, r.updated, r.candidates.map((c) => c.updatedAt)], [1, 1, ['2', '3', '1']]);
});

test('読み込んだ値は、画面に差し込める形にそろえる', () => {
  const c = load().run(`sanitizeCandidate({id:"x');alert(1)//", scores:{skill:'<img>',culture:4}, questions:[{q:1}], positionType:'admin'})`);
  assert.match(c.id, /^[a-z0-9]+$/);
  assert.equal(c.scores.skill, 0);
  assert.equal(c.scores.culture, 4);
  assert.equal(c.category, 'admin');
});

test('同じ氏名をまとめ、2点以上ひらいた軸を示す', () => {
  const app = load();
  assert.equal(app.run(`groupByCandidate([{id:'1',name:'架空 花子',interviewerName:'A'},{id:'2',name:'架空花子',interviewerName:'B'},{id:'3',name:''},{id:'4',name:''}]).length`), 3);
  assert.deepEqual(app.run(`splitAxes([{scores:{skill:2,culture:3,resilience:0}},{scores:{skill:4,culture:4,resilience:5}}])`), ['skill']);
});

test('テンプレを入れ替えても、回答は失われない', () => {
  const r = load().run(`mergeQuestions([{q:'A',fact:'fa',impression:''},{q:'B',fact:'fb',impression:''},{q:'C',fact:'',impression:''}],['B','D'])`);
  assert.deepEqual(r.map((x) => [x.q, x.fact]), [['B', 'fb'], ['D', ''], ['A', 'fa']]);
});

test('配布したシートを2人が採点して戻しても、両方残る(人事→2人→人事)', () => {
  const hr = load();
  hr.run(`state.candidates=[Object.assign(makeBlankCandidate(),{id:'s1',name:'架空 花子',position:'主任',updatedAt:'1'}), Object.assign(makeBlankCandidate(),{id:'blank',updatedAt:'1'})]; state.currentId='s1'`);
  const sheet = hr.run(`exportData('s1')`);
  assert.deepEqual(sheet.candidates.map((c) => c.id), ['s1']);
  const score = (who, n, at) => {
    const app = load();
    app.run(`state.candidates = mergeCandidates([], ${JSON.stringify(sheet.candidates)}.map(sanitizeCandidate)).candidates`);
    app.run(`Object.assign(state.candidates[0], {interviewerName:'${who}', updatedAt:'${at}'}); state.candidates[0].scores.skill=${n}`);
    return app.run(`exportData()`).candidates;
  };
  const a = score('面接官A', 2, '2');
  const b = score('面接官B', 5, '3');
  const back = (list) => `state.candidates = mergeCandidates(state.candidates, ${JSON.stringify(list)}.map(sanitizeCandidate)).candidates`;
  hr.run(back(a)); hr.run(back(b));
  const records = () => hr.run(`state.candidates.filter(c => !isBlank(c)).map(c => [c.interviewerName, c.scores.skill])`);
  assert.deepEqual(records(), [['面接官A', 2], ['面接官B', 5]]);
  // 同じ面接官の読み直しは更新、配布シートの読み直しは何も変えない
  b[0].scores.skill = 4; b[0].updatedAt = '4';
  hr.run(back(b)); hr.run(back(a)); hr.run(back(sheet.candidates));
  assert.deepEqual(records(), [['面接官A', 2], ['面接官B', 4]]);
  assert.equal(hr.run(`groupByCandidate(state.candidates.filter(c => !isBlank(c))).length`), 1);
});

test('面接官名が空のまま内容が食い違えば、聞かずに両方残す', () => {
  const app = load();
  const r = app.run(`(() => { const c = (n, at) => sanitizeCandidate({id:'x', name:'架空', scores:{skill:n}, updatedAt: at, category:'other', level:'staff'});
    const r = mergeCandidates([c(5,'1')], [c(1,'2')]); const again = mergeCandidates(r.candidates, [c(1,'2')]);
    return [r.candidates.map(x => x.scores.skill), r.kept, again.candidates.length]; })()`);
  assert.deepEqual(r, [[5, 1], 1, 2]);
});

test('同じ氏名でも、別々に作られ面接官が重なる記録は分ける', () => {
  const app = load();
  const g = (list) => app.run(`groupByCandidate(${JSON.stringify(list)}).map(g => g.map(r => r.id))`);
  const c = (id, interviewerName) => ({ id, name: '架空', position: '主任', interviewerName });
  assert.deepEqual(g([c('a', 'X'), c('b', 'X')]), [['a'], ['b']]);
  assert.deepEqual(g([c('a', 'X'), c('a-iv1', 'Y'), c('b', 'X'), c('b-iv2', 'Y')]), [['a', 'a-iv1'], ['b', 'b-iv2']]);
  assert.deepEqual(g([c('a', 'X'), c('b', 'Y')]), [['a', 'b']]);
});

test('1つのファイルの中の同じ系統の記録は、同じ面接官名でも潰さない', () => {
  const app = load();
  const r = app.run(`(() => { const c = (id, memo, at) => sanitizeCandidate({id, name:'架空', interviewerName:'部長', memo, updatedAt: at, category:'other', level:'staff'});
    const file = [c('x-iva', 'B', '2'), c('x', 'A', '1')];
    const once = mergeCandidates([], file).candidates; const twice = mergeCandidates(once, file);
    return [once.map(x => x.memo), twice.candidates.length, twice.added, twice.updated]; })()`);
  assert.deepEqual(r, [['B', 'A'], 2, 0, 0]);
});

test('中身のない記録は、書き出しに入れない', () => {
  const app = load();
  app.run(`state.candidates=[Object.assign(makeBlankCandidate(),{interviewerName:'面接官A'})]`);
  assert.equal(app.run(`exportData().candidates.length`), 0);
});

test('同じ氏名でも応募ポジションが違えば分ける。職種は決まった値だけ', () => {
  const app = load();
  assert.equal(app.run(`groupByCandidate([{id:'1',name:'架空',position:'看護師'},{id:'2',name:'架空',position:'医事'}]).length`), 2);
  assert.equal(app.run(`sanitizeCandidate({id:'a',category:'__proto__',level:'<i>'}).category`), 'other');
});

test('聞かないことに、労働組合の加入状況と学生運動を含む', () => {
  assert.match(html, /労働組合\(加入状況や活動歴など\)、学生運動などの社会運動/);
});
