// The rhyme rules window: every rule in the order it is tried, each one switched on or off, renamed,
// shown from a chosen count, moved up or down; the writer's own rules can be added, edited and
// removed, and a preset copied into one to change it. Every change is handed to onChange at once.
import { POSITIONS, LINKS, PRESETS, PRESET_NOTES, cleanRule } from './rhymerules.js';

const KIND_NAMES = { rhyme: '押韻', lines: '句尾排列', triplet: '三連音' };
const SHAPES = { AAAA: 'AAAA 一韻到底', AABB: 'AABB 成對', ABAB: 'ABAB 交叉', ABBA: 'ABBA 包圍' };

// el: the modal; rules: the rules in use; onChange(rules) after every change; confirm(text) → Promise<boolean>;
// split() goes on to cutting the song's lines.
export function openRules(el, rules, onChange, confirm, split = null) {
  let list = rules.map((r) => ({ ...r }));
  let editing = null;          // the rule in the form, or null for the list
  const card = el.querySelector('.modal-card');
  const commit = () => onChange(list.map((r) => ({ ...r })));
  const close = () => { el.hidden = true; document.removeEventListener('keydown', esc, true); };
  const esc = (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (editing) { editing = null; draw(); } else close();
  };
  document.addEventListener('keydown', esc, true);
  el.onpointerdown = (e) => { if (e.target === el) close(); };
  el.hidden = false;
  draw();

  function draw() {
    card.replaceChildren();
    if (editing) drawForm(); else drawList();
  }

  function drawList() {
    card.append(h('h2', '押法規則'),
      h('p', '播放時，每次押韻由上往下找第一條符合的規則，用它的名字顯示；次數照韻腳組算，名字換了也不會多算。「{押}」會換成幾押（雙押、三押…）。句子預設一小節一句，按「分句」可以自己切。', 'modal-tip'));
    const rows = h('div', null, 'rules-list');
    list.forEach((r, i) => rows.append(row(r, i)));
    card.append(rows);
    const add = button('＋ 新增規則', () => { editing = newRule(); draw(); });
    const reset = button('全部還原預設', async () => {
      if (!(await confirm('把預設規則的開關、名字、起跳、順序都還原，並刪掉你新增的規則？'))) return;
      list = PRESETS.map((p) => ({ ...p, preset: true }));
      commit();
      draw();
    });
    const done = button('完成', close, 'primary');
    const cut = split ? [button('分句…', () => { close(); split(); })] : [];
    card.append(h('div', [add, reset, ...cut, h('span', null, 'rules-gap'), done], 'modal-actions'));
  }

  function row(r, i) {
    const on = button(r.on ? '開' : '關', () => { r.on = !r.on; commit(); draw(); }, `btn chip rule-on${r.on ? ' on' : ''}`);
    on.title = r.on ? '按一下關掉這條' : '按一下打開這條';
    const name = document.createElement('input');
    name.className = 'rule-name';
    name.value = r.label;
    name.maxLength = 24;
    name.setAttribute('aria-label', '顯示的名字');
    name.addEventListener('change', () => { r.label = name.value.trim() || r.label; name.value = r.label; commit(); });
    const from = stepper(r.from, 1, 99, (v) => { r.from = v; commit(); });
    const what = h('span', r.preset ? PRESET_NOTES[r.id] : describe(r), 'rule-note');
    const tag = h('span', KIND_NAMES[r.kind], `rule-kind k-${r.kind}`);
    const up = button('↑', () => move(i, -1), 'step');
    const down = button('↓', () => move(i, 1), 'step');
    up.disabled = i === 0;
    down.disabled = i === list.length - 1;
    up.title = '往前（先比對）';
    down.title = '往後';
    const tools = r.preset
      ? [button('複製', () => { editing = { ...copyOf(r) }; draw(); }, 'btn small')]
      : [button('編輯', () => { editing = { ...r }; draw(); }, 'btn small'),
        button('刪除', async () => {
          if (!(await confirm(`刪掉規則「${r.label}」？`))) return;
          list.splice(i, 1);
          commit();
          draw();
        }, 'btn small')];
    const el = h('div', [on, tag, name, h('span', '從', 'rule-from-label'), from, h('span', '次起', 'rule-from-label'), what, h('span', [up, down, ...tools], 'rule-tools')], `rule-row${r.on ? '' : ' off'}`);
    return el;
  }

  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    commit();
    draw();
  }

  function drawForm() {
    const r = editing;
    const isNew = !list.some((x) => x.id === r.id);
    card.append(h('h2', isNew ? '新增規則' : '編輯規則'));
    const form = h('div', null, 'rule-form');
    const label = document.createElement('input');
    label.className = 'rule-name wide';
    label.value = r.label;
    label.maxLength = 24;
    label.addEventListener('input', () => { r.label = label.value; });
    form.append(field('顯示的名字', [label, h('span', '「{押}」會換成幾押，例如「隔句{押}」→ 隔句三押', 'rule-hint')]));
    form.append(field('種類', [seg(KIND_NAMES, r.kind, (v) => { r.kind = v; draw(); })]));
    if (r.kind === 'rhyme') {
      form.append(field('幾個音節', [h('span', '最少', 'rule-from-label'), stepper(r.min, 0, 32, (v) => { r.min = v; }),
        h('span', '最多', 'rule-from-label'), stepper(r.max, 0, 32, (v) => { r.max = v; }), h('span', '0＝不限', 'rule-hint')]));
      form.append(field('在句子的哪裡', [seg(POSITIONS, r.pos, (v) => { r.pos = v; })]));
      form.append(field('跟同一組上一次的關係', [seg(LINKS, r.link, (v) => { r.link = v; draw(); })]));
      if (r.link === 'apart') form.append(field('中間隔幾句', [stepper(r.apart, 1, 8, (v) => { r.apart = v; })]));
      if (r.link === 'chain' || r.link === 'skip') form.append(field('最多往回幾句', [stepper(r.within, 0, 8, (v) => { r.within = v; }), h('span', '0＝只算同一句', 'rule-hint')]));
    }
    if (r.kind === 'lines') form.append(field('四句句尾', [seg(SHAPES, r.shape, (v) => { r.shape = v; })]));
    const fromHint = r.kind === 'lines' && r.shape === 'AAAA' ? '連續幾句起才顯示' : r.kind === 'triplet' ? '連續幾拍起才顯示' : '同一組第幾次起才顯示';
    form.append(field('從第幾次', [stepper(r.from, 1, 99, (v) => { r.from = v; }), h('span', fromHint, 'rule-hint')]));
    card.append(form);
    const cancel = button('取消', () => { editing = null; draw(); });
    const save = button(isNew ? '加到最前面' : '存好', () => {
      const clean = cleanRule({ ...r, label: r.label.trim() || '{押}' });
      if (isNew) list.unshift(clean);
      else list[list.findIndex((x) => x.id === r.id)] = clean;
      editing = null;
      commit();
      draw();
    }, 'primary');
    card.append(h('div', [cancel, save], 'modal-actions'));
    label.focus();
  }
}

function newRule() {
  return { id: newId(), kind: 'rhyme', label: '{押}', on: true, from: 1, min: 0, max: 0, pos: 'any', link: 'any', apart: 1, within: 1, shape: 'ABAB' };
}

function copyOf(p) {
  const { preset: _, ...r } = p;
  return { ...newRule(), ...r, id: newId() };
}

function newId() {
  return `U${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

// A written-out reading of one of the writer's rules.
export function describe(r) {
  if (r.kind === 'triplet') return `連續 ${r.from} 拍以上的三連音`;
  if (r.kind === 'lines') return `四句句尾 ${r.shape}`;
  const parts = [];
  if (r.min && r.max && r.min === r.max) parts.push(`${r.min} 個音節`);
  else if (r.min || r.max) parts.push(`${r.min || 1}～${r.max || '∞'} 個音節`);
  if (r.pos !== 'any') parts.push(POSITIONS[r.pos]);
  if (r.link === 'apart') parts.push(`隔 ${r.apart} 句`);
  else if (r.link === 'chain' || r.link === 'skip') parts.push(`${LINKS[r.link]}（${r.within ? `${r.within} 句內` : '同一句'}）`);
  else if (r.link !== 'any') parts.push(LINKS[r.link]);
  return parts.join('・') || '每一次押韻';
}

function h(tag, content, cls) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (Array.isArray(content)) el.append(...content);
  else if (content != null) el.textContent = content;
  return el;
}

function button(text, onClick, cls = 'btn') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = cls === 'primary' ? 'btn primary' : cls;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function field(name, parts) {
  return h('div', [h('span', name, 'label rule-field-name'), h('div', parts, 'rule-field-body')], 'rule-field');
}

function seg(options, value, pick) {
  const wrap = h('div', null, 'seg small');
  for (const [key, text] of Object.entries(options)) {
    const b = button(text, () => {
      for (const x of wrap.children) x.classList.remove('on');
      b.classList.add('on');
      pick(key);
    }, `btn${key === value ? ' on' : ''}`);
    wrap.append(b);
  }
  return wrap;
}

function stepper(value, lo, hi, set) {
  const input = document.createElement('input');
  input.inputMode = 'numeric';
  input.className = 'rule-num';
  input.value = String(value);
  const apply = (v) => {
    const n = Math.min(hi, Math.max(lo, Math.round(Number(v)) || lo));
    input.value = String(n);
    set(n);
  };
  input.addEventListener('change', () => apply(input.value));
  const minus = button('−', () => apply(Number(input.value) - 1), 'step');
  const plus = button('+', () => apply(Number(input.value) + 1), 'step');
  return h('span', [minus, input, plus], 'stepper rule-stepper');
}
