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
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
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
  assert.equal(app.run(`groupByCandidate([{id:'1',name:'架空 花子'},{id:'2',name:'架空花子'},{id:'3',name:''},{id:'4',name:''}]).length`), 3);
  assert.deepEqual(app.run(`splitAxes([{scores:{skill:2,culture:3,resilience:0}},{scores:{skill:4,culture:4,resilience:5}}])`), ['skill']);
});

test('テンプレを入れ替えても、回答は失われない', () => {
  const r = load().run(`mergeQuestions([{q:'A',fact:'fa',impression:''},{q:'B',fact:'fb',impression:''},{q:'C',fact:'',impression:''}],['B','D'])`);
  assert.deepEqual(r.map((x) => [x.q, x.fact]), [['B', 'fb'], ['D', ''], ['A', 'fa']]);
});
