/* Gryzek — wspólny serwer (Vercel Function).
   Jeden dokument szkoły (nauczycielki, dzieci, rodzice, zestawy, nagrody) + osobny postęp każdego dziecka.
   Magazyn: Upstash Redis (KV_REST_API_URL / KV_REST_API_TOKEN), lokalnie plik JSON (GRYZEK_FILE). */
const crypto = require('crypto');
const fs = require('fs');

/* Vercel może dodać własny prefiks (np. STORAGE_KV_REST_API_URL) — szukamy po końcówce nazwy */
const envEnd = (...ends) => { for (const e of ends) { const k = Object.keys(process.env).find(n => n === e || n.endsWith('_' + e)); if (k && process.env[k]) return process.env[k]; } return ''; };
const R_URL = envEnd('KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL', 'REDIS_REST_URL');
const R_TOK = envEnd('KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_TOKEN', 'REDIS_REST_TOKEN');
const FILE = process.env.GRYZEK_FILE;

/* ---------- AI: układanie zasady nauczycielki (tylko forma, bez zmiany treści) ---------- */
const AI_KEY = envEnd('ANTHROPIC_API_KEY');
const RULE_SYSTEM = `You lay out an English-grammar rule that a teacher wrote for Polish children (age 7-12) so it reads clearly in a kids' app.

Your only job is FORM, never content:
- Keep the teacher's own words. Do not rephrase, summarise, translate, correct, explain or add facts, examples or sentences.
- Do not drop anything the teacher wrote. Every word of the input must appear in the output.
- A heading or table cell must be a phrase copied from the teacher's text (for example "I can" or "Zasada: I can i I can't"). You may put one emoji at the start of a heading.
- If the text is already short or simple, keep it short. Less markup is better than too much.

Markup the app understands (one item per line):
# text — heading
pattern | example — one table row; put rows of a table on consecutive lines; " // " inside a cell starts a new line in that cell
- text — list item
! text — "watch out" box for an important warning or exception
> text — small hint
**text** — key word (bold, accent colour)
==text== — yellow highlighter
{g:text} green, {r:text} red, {b:text} blue, {o:text} orange, {f:text} purple
empty line — space between parts

Good habits: the English pattern goes in the left cell, its Polish meaning or the teacher's example in the right cell; mark the grammar word itself (can, can't, is, are…) with **…**; use green for positive/correct forms and red for negative forms only when that matches the teacher's text.

Reply with the marked-up rule only: no introduction, no comments, no code fences.`;
let anthropic = null;
async function aiFormatRule(topic, text) {
  if (!AI_KEY) throw new HttpErr(503, 'AI nie jest podłączone (brak ANTHROPIC_API_KEY)', { noAI: true });
  if (!anthropic) { const A = require('@anthropic-ai/sdk'); anthropic = new (A.default || A)({ apiKey: AI_KEY, timeout: 50000, maxRetries: 1 }); }
  const msg = await anthropic.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 8000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: RULE_SYSTEM,
    messages: [{ role: 'user', content: (topic ? 'Topic: ' + topic + '\n\n' : '') + 'Teacher\'s rule (lay it out, keep every word):\n<rule>\n' + text + '\n</rule>' }],
  });
  if (msg.stop_reason === 'refusal') throw new HttpErr(422, 'AI odmówiło ułożenia tego tekstu');
  let out = msg.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  out = out.replace(/^\`\`\`[a-z]*\n?/i, '').replace(/\n?\`\`\`$/, '').trim();
  if (!out) throw new HttpErr(502, 'AI nie zwróciło tekstu');
  if (msg.stop_reason === 'max_tokens') throw new HttpErr(422, 'Zasada jest za długa dla AI — podziel ją na części');
  return out.slice(0, 8000);
}

/* ---------- magazyn ---------- */
async function redis(...args) {
  const r = await fetch(R_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + R_TOK, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
function fileRead() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return {}; } }
const store = {
  ok: () => !!(R_URL && R_TOK) || !!FILE,
  async get(k) {
    if (R_URL) { const v = await redis('GET', k); return v == null ? null : JSON.parse(v); }
    const d = fileRead(); return d[k] == null ? null : d[k];
  },
  async set(k, v) {
    if (R_URL) return redis('SET', k, JSON.stringify(v));
    const d = fileRead(); d[k] = v; fs.writeFileSync(FILE, JSON.stringify(d));
  },
  async del(k) {
    if (R_URL) return redis('DEL', k);
    const d = fileRead(); delete d[k]; fs.writeFileSync(FILE, JSON.stringify(d));
  },
  async incr(k, ttl) {
    if (R_URL) { const n = await redis('INCR', k); if (n === 1) await redis('EXPIRE', k, ttl); return n; }
    const d = fileRead(); const e = d[k] && d[k].exp > Date.now() ? d[k] : { n: 0, exp: Date.now() + ttl * 1000 }; e.n++; d[k] = e; fs.writeFileSync(FILE, JSON.stringify(d)); return e.n;
  },
};
const K_SCHOOL = 'gry:school', kProg = id => 'gry:prog:' + id, kFail = ip => 'gry:fail:' + ip;
/* tablica dziecka: spis stron + każda strona osobno (obrazek zadania może być duży) */
const kBoard = id => 'gry:board:' + id, kPage = (id, pid) => 'gry:bp:' + id + ':' + pid;

/* ---------- pomocnicze ---------- */
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const pinOk = p => typeof p === 'string' && /^\d{4,8}$/.test(p);
const tokOk = t => typeof t === 'string' && /^[A-Za-z0-9]{8,40}$/.test(t);
const idOk = t => typeof t === 'string' && /^[A-Za-z0-9_\-]{1,40}$/.test(t);
const newId = p => p + crypto.randomBytes(5).toString('hex');
function eqHash(a, b) { if (!a || !b || a.length !== b.length) return false; return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
class HttpErr extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
const fail = (code, msg, extra) => { throw new HttpErr(code, msg, extra); };

function emptySchool() {
  return { v: 1, salt: crypto.randomBytes(16).toString('hex'), admin: { pinHash: '' }, teachers: [], parents: [], profiles: [], sets: [], deleted: [], rewards: null, rules: null, settings: null, updated: Date.now() };
}
async function loadSchool() { return (await store.get(K_SCHOOL)) || emptySchool(); }
async function saveSchool(s) { s.updated = Date.now(); await store.set(K_SCHOOL, s); }
const hashPin = (s, pin) => sha(s.salt + ':' + pin);

async function checkPin(s, req, hash, pin) {
  const ip = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || 'local').split(',')[0].trim();
  if (!pinOk(pin)) fail(401, 'Zły PIN');
  if (eqHash(hash, hashPin(s, pin))) return;
  const n = await store.incr(kFail(ip), 900);
  await new Promise(r => setTimeout(r, 400));
  if (n >= 10) fail(429, 'Za dużo prób. Spróbuj za 15 minut.');
  fail(401, 'Zły PIN');
}
/* kto pyta: administrator albo nauczycielka */
async function staff(s, req, b) {
  if (b.role === 'admin') {
    if (!s.admin.pinHash) fail(409, 'Najpierw ustaw PIN administratora');
    await checkPin(s, req, s.admin.pinHash, b.pin);
    return { role: 'admin', id: 'admin', name: 'Administrator' };
  }
  if (b.role === 'teacher') {
    const t = s.teachers.find(x => x.id === b.id);
    if (!t) fail(404, 'Nie ma takiej nauczycielki');
    await checkPin(s, req, t.pinHash, b.pin);
    return { role: 'teacher', id: t.id, name: t.name };
  }
  fail(400, 'Brak roli');
}
const pubParent = p => ({ id: p.id, name: p.name, kids: p.kids || [], token: p.token, owner: p.owner, hasPin: !!p.pinHash });
async function progressOf(ids) {
  const out = {};
  await Promise.all(ids.map(async id => { const p = await store.get(kProg(id)); if (p) out[id] = p; }));
  return out;
}
/* widok dla zalogowanej osoby: administrator widzi wszystko, nauczycielka — swoje dzieci i wspólną bazę */
async function staffView(s, who) {
  const mine = x => who.role === 'admin' || x.owner === who.id;
  const profiles = s.profiles.filter(mine);
  return {
    me: who,
    teachers: s.teachers.map(t => ({ id: t.id, name: t.name })),
    profiles, parents: s.parents.filter(p => mine(p) || (p.kids || []).some(k => profiles.some(x => x.id === k))).map(pubParent),
    sets: s.sets, deleted: s.deleted, rewards: s.rewards, rules: s.rules, settings: s.settings,
    progress: await progressOf(profiles.map(p => p.id)),
    updated: s.updated,
  };
}
function cleanProfile(p, owner) {
  if (!p || !idOk(p.id) || !tokOk(p.token)) return null;
  return { id: p.id, name: String(p.name || '').slice(0, 30), age: +p.age || 11, avatar: String(p.avatar || '🦊').slice(0, 8), theme: String(p.theme || 'slodki').slice(0, 20), only: Array.isArray(p.only) ? p.only.filter(idOk).slice(0, 300) : [], owner, token: p.token,
    lesson: Array.isArray(p.lesson) ? p.lesson.filter(idOk).slice(0, 300) : [],
    hw: p.hw && Array.isArray(p.hw.sets) ? { sets: p.hw.sets.filter(idOk).slice(0, 100), board: Array.isArray(p.hw.board) ? p.hw.board.filter(idOk).slice(0, 30) : [], note: String(p.hw.note || '').slice(0, 300), d: +p.hw.d || Date.now() } : null };
}
function findKid(s, id, t) {
  const p = s.profiles.find(x => x.id === id);
  if (!p || !tokOk(t) || !eqHash(sha(p.token), sha(t))) fail(404, 'Link jest nieaktualny. Poproś o nowy.');
  return p;
}
/* ---------- tablica ---------- */
const BG = ['light', 'grid', 'dark'];
function cleanItems(a) {
  if (!Array.isArray(a)) return [];
  return a.slice(0, 3000).map(it => {
    if (!it || typeof it !== 'object') return null;
    const c = /^#[0-9a-fA-F]{6}$/.test(it.c) ? it.c : '#222222';
    if (it.k === 't') return { k: 't', x: +it.x || 0, y: +it.y || 0, s: Math.min(200, +it.s || 40), c, v: String(it.v || '').slice(0, 300) };
    if (it.k === 's' && Array.isArray(it.p)) return { k: 's', t: ['pen', 'marker', 'hl'].includes(it.t) ? it.t : 'pen', c, w: Math.min(120, +it.w || 4), p: it.p.slice(0, 4000).map(n => Math.round(+n || 0)) };
    return null;
  }).filter(Boolean);
}
function kidOf(s, who, id) {
  const p = s.profiles.find(x => x.id === id && (who.role === 'admin' || x.owner === who.id));
  if (!p) fail(404, 'Nie ma takiego dziecka');
  return p;
}
const boardIdx = async id => (await store.get(kBoard(id))) || { pages: [] };
function idxEntry(pg) { return { id: pg.id, title: pg.title, bg: pg.bg, img: !!pg.img, n: (pg.items || []).length, kn: ((pg.kid && pg.kid.items) || []).length, kd: (pg.kid && pg.kid.done) || 0, upd: pg.upd }; }
async function putPage(kid, pg) {
  if (JSON.stringify(pg).length > 950000) fail(413, 'Strona jest za duża — użyj mniejszego obrazka');
  pg.upd = Date.now();
  await store.set(kPage(kid, pg.id), pg);
  const idx = await boardIdx(kid);
  const i = idx.pages.findIndex(x => x.id === pg.id);
  if (i >= 0) idx.pages[i] = idxEntry(pg); else idx.pages.push(idxEntry(pg));
  await store.set(kBoard(kid), idx);
  return idx;
}
async function dropBoard(kid) {
  const idx = await boardIdx(kid);
  await Promise.all(idx.pages.map(x => store.del(kPage(kid, x.id))));
  await store.del(kBoard(kid));
}
const hwPages = p => (p.hw && Array.isArray(p.hw.board) ? p.hw.board : []);

function kidPack(s, p) {
  return { profile: { id: p.id, name: p.name, age: p.age, avatar: p.avatar, theme: p.theme, only: p.only, hw: p.hw || null }, sets: s.sets.filter(x => p.only.includes(x.id)), rewards: s.rewards, rules: s.rules, settings: s.settings };
}

/* ---------- akcje ---------- */
const actions = {
  async status(s) {
    return { ready: true, hasAdmin: !!s.admin.pinHash, teachers: s.teachers.map(t => ({ id: t.id, name: t.name })) };
  },
  async setupAdmin(s, req, b) {
    if (s.admin.pinHash) fail(409, 'PIN administratora jest już ustawiony');
    if (!pinOk(b.pin)) fail(400, 'PIN: od 4 do 8 cyfr');
    s.admin.pinHash = hashPin(s, b.pin);
    await saveSchool(s);
    return staffView(s, { role: 'admin', id: 'admin', name: 'Administrator' });
  },
  async login(s, req, b) { return staffView(s, await staff(s, req, b)); },
  /* zapis panelu: upsert po id + jawne listy usuniętych (żeby dwie osoby naraz nie skasowały sobie zmian).
     Nauczycielka zmienia tylko swoje dzieci i ich rodziców; baza tematów i nagrody są wspólne. */
  async save(s, req, b) {
    const who = await staff(s, req, b);
    const d = b.data || {};
    const own = x => who.role === 'admin' || x.owner === who.id;
    const ownP = x => own(x) || (x.kids || []).some(k => s.profiles.some(p => p.id === k && own(p)));
    const defOwner = who.role === 'admin' ? 'admin' : who.id;
    const teacherIds = new Set(['admin', ...s.teachers.map(t => t.id)]);
    for (const raw of (Array.isArray(d.profiles) ? d.profiles.slice(0, 500) : [])) {
      if (!raw || !idOk(raw.id)) continue;
      const ex = s.profiles.find(x => x.id === raw.id);
      if (ex && !own(ex)) continue;
      const p = cleanProfile(raw, who.role === 'admin' && teacherIds.has(raw.owner) ? raw.owner : ex ? ex.owner : defOwner);
      if (!p) continue;
      if (ex) Object.assign(ex, p); else s.profiles.push(p);
    }
    for (const id of (Array.isArray(d.removedKids) ? d.removedKids : [])) {
      const ex = s.profiles.find(x => x.id === id);
      if (!ex || !own(ex)) continue;
      s.profiles = s.profiles.filter(x => x.id !== id);
      s.parents.forEach(p => { p.kids = (p.kids || []).filter(k => k !== id); });
      await store.del(kProg(id));
      await dropBoard(id);
    }
    for (const raw of (Array.isArray(d.parents) ? d.parents.slice(0, 500) : [])) {
      if (!raw || !idOk(raw.id) || !tokOk(raw.token)) continue;
      const ex = s.parents.find(x => x.id === raw.id);
      if (ex && !ownP(ex)) continue;
      let pinHash = ex ? ex.pinHash : '';
      if (raw.newPin === '') pinHash = '';
      else if (pinOk(raw.newPin)) pinHash = hashPin(s, raw.newPin);
      const p = { id: raw.id, name: String(raw.name || '').slice(0, 30), kids: (raw.kids || []).filter(idOk), token: raw.token, owner: who.role === 'admin' && teacherIds.has(raw.owner) ? raw.owner : (ex ? ex.owner : defOwner), pinHash };
      if (ex) Object.assign(ex, p); else s.parents.push(p);
    }
    for (const id of (Array.isArray(d.removedParents) ? d.removedParents : [])) {
      const ex = s.parents.find(x => x.id === id);
      if (ex && ownP(ex)) s.parents = s.parents.filter(x => x.id !== id);
    }
    for (const set of (Array.isArray(d.sets) ? d.sets.slice(0, 1000) : [])) {
      if (!set || !idOk(set.id)) continue;
      const i = s.sets.findIndex(x => x.id === set.id);
      if (i >= 0) s.sets[i] = set; else s.sets.push(set);
    }
    const rmSets = new Set(Array.isArray(d.removedSets) ? d.removedSets : []);
    if (rmSets.size) s.sets = s.sets.filter(x => !rmSets.has(x.id));
    if (Array.isArray(d.deleted)) s.deleted = d.deleted.filter(idOk);
    if (Array.isArray(d.rewards)) s.rewards = d.rewards.slice(0, 50);
    if (d.rules && typeof d.rules === 'object') s.rules = d.rules;
    if (d.settings && typeof d.settings === 'object') s.settings = d.settings;
    if (JSON.stringify(s).length > 900000) fail(413, 'Za dużo danych w bazie');
    await saveSchool(s);
    return { ok: true, updated: s.updated, parents: s.parents.filter(ownP).map(pubParent) };
  },
  async resetProgress(s, req, b) {
    const who = await staff(s, req, b);
    const p = s.profiles.find(x => x.id === b.kid && (who.role === 'admin' || x.owner === who.id));
    if (!p) fail(404, 'Nie ma takiego dziecka');
    const old = await store.get(kProg(p.id));
    await store.set(kProg(p.id), { epoch: ((old && old.epoch) || 0) + 1, data: {}, th: old && old.th });
    return { ok: true };
  },
  /* administrator: nauczycielki i własny PIN */
  async teachers(s, req, b) {
    const who = await staff(s, req, b);
    const op = b.op;
    if (op === 'myPin') {
      if (!pinOk(b.newPin)) fail(400, 'PIN: od 4 do 8 cyfr');
      if (who.role === 'admin') s.admin.pinHash = hashPin(s, b.newPin);
      else s.teachers.find(x => x.id === who.id).pinHash = hashPin(s, b.newPin);
      await saveSchool(s);
      return staffView(s, who);
    }
    if (who.role !== 'admin') fail(403, 'Tylko administrator');
    if (op === 'add') {
      if (!String(b.name || '').trim()) fail(400, 'Podaj imię');
      if (!pinOk(b.newPin)) fail(400, 'PIN: od 4 do 8 cyfr');
      s.teachers.push({ id: newId('t'), name: String(b.name).trim().slice(0, 30), pinHash: hashPin(s, b.newPin) });
    } else if (op === 'pin') {
      const t = s.teachers.find(x => x.id === b.id); if (!t) fail(404, 'Nie ma takiej nauczycielki');
      if (!pinOk(b.newPin)) fail(400, 'PIN: od 4 do 8 cyfr');
      t.pinHash = hashPin(s, b.newPin);
    } else if (op === 'rename') {
      const t = s.teachers.find(x => x.id === b.id); if (!t) fail(404, 'Nie ma takiej nauczycielki');
      t.name = String(b.name || t.name).trim().slice(0, 30);
    } else if (op === 'del') {
      s.teachers = s.teachers.filter(x => x.id !== b.id);
      /* dzieci i rodzice usuniętej nauczycielki przechodzą do administratora */
      s.profiles.forEach(p => { if (p.owner === b.id) p.owner = 'admin'; });
      s.parents.forEach(p => { if (p.owner === b.id) p.owner = 'admin'; });
        } else fail(400, 'Nieznana operacja');
    await saveSchool(s);
    return staffView(s, who);
  },
  /* tablica — nauczycielka (albo administrator) */
  async aiRule(s, req, b) {
    await staff(s, req, b);
    const text = String(b.text || '').trim(), topic = String(b.topic || '').trim().slice(0, 120);
    if (!text) throw new HttpErr(400, 'Brak tekstu zasady');
    if (text.length > 4000) throw new HttpErr(413, 'Tekst jest za długi (max 4000 znaków)');
    return { text: await aiFormatRule(topic, text) };
  },
  async boardIndex(s, req, b) { const who = await staff(s, req, b); const p = kidOf(s, who, b.kid); return boardIdx(p.id); },
  async boardGet(s, req, b) {
    const who = await staff(s, req, b); const p = kidOf(s, who, b.kid);
    if (!idOk(b.page)) fail(400, 'Zła strona');
    return { page: await store.get(kPage(p.id, b.page)) };
  },
  async boardSave(s, req, b) {
    const who = await staff(s, req, b); const p = kidOf(s, who, b.kid);
    const raw = b.page || {}; if (!idOk(raw.id)) fail(400, 'Zła strona');
    const old = (await store.get(kPage(p.id, raw.id))) || { id: raw.id, img: null, kid: { items: [], done: 0 } };
    const pg = { id: raw.id, title: String(raw.title || old.title || 'Strona').slice(0, 40), bg: BG.includes(raw.bg) ? raw.bg : 'light', items: cleanItems(raw.items), img: old.img || null, kid: old.kid || { items: [], done: 0 } };
    if (raw.img === null) pg.img = null;
    else if (typeof raw.img === 'string') { if (!/^data:image\/(jpeg|png|webp);base64,/.test(raw.img)) fail(400, 'Zły obrazek'); pg.img = raw.img; }
    if (Array.isArray(raw.kitems)) pg.kid = { items: cleanItems(raw.kitems), done: raw.kdone ? (old.kid && old.kid.done) || Date.now() : 0 };
    return { index: await putPage(p.id, pg), upd: pg.upd };
  },
  async boardDel(s, req, b) {
    const who = await staff(s, req, b); const p = kidOf(s, who, b.kid);
    if (!idOk(b.page)) fail(400, 'Zła strona');
    await store.del(kPage(p.id, b.page));
    const idx = await boardIdx(p.id); idx.pages = idx.pages.filter(x => x.id !== b.page); await store.set(kBoard(p.id), idx);
    return idx;
  },
  async boardOrder(s, req, b) {
    const who = await staff(s, req, b); const p = kidOf(s, who, b.kid);
    const idx = await boardIdx(p.id); const ord = Array.isArray(b.order) ? b.order : [];
    idx.pages.sort((x, y) => ord.indexOf(x.id) - ord.indexOf(y.id)); await store.set(kBoard(p.id), idx);
    return idx;
  },
  /* tablica — dziecko widzi tylko strony zadane jako praca domowa i pisze na swojej warstwie */
  async kidBoard(s, req, b) {
    const p = findKid(s, b.id, b.t); const hw = hwPages(p);
    const idx = await boardIdx(p.id);
    return { pages: hw.map(id => idx.pages.find(x => x.id === id)).filter(Boolean) };
  },
  async kidBoardGet(s, req, b) {
    const p = findKid(s, b.id, b.t);
    if (!hwPages(p).includes(b.page)) fail(403, 'Ta strona nie jest zadana');
    return { page: await store.get(kPage(p.id, b.page)) };
  },
  async kidBoardSave(s, req, b) {
    const p = findKid(s, b.id, b.t);
    if (!hwPages(p).includes(b.page)) fail(403, 'Ta strona nie jest zadana');
    const pg = await store.get(kPage(p.id, b.page)); if (!pg) fail(404, 'Nie ma tej strony');
    pg.kid = { items: cleanItems(b.items), done: b.done ? (pg.kid && pg.kid.done) || Date.now() : 0 };
    await putPage(p.id, pg);
    return { ok: true, done: pg.kid.done };
  },
  /* dziecko: wchodzi swoim linkiem, bez PIN-u */
  async kidLoad(s, req, b) {
    const p = findKid(s, b.id, b.t);
    const prog = (await store.get(kProg(p.id))) || { epoch: 0, data: {} };
    return { ...kidPack(s, p), progress: prog };
  },
  async kidSave(s, req, b) {
    const p = findKid(s, b.id, b.t);
    const old = (await store.get(kProg(p.id))) || { epoch: 0, data: {} };
    if ((b.epoch || 0) !== (old.epoch || 0)) fail(409, 'Postępy zostały wyzerowane', { progress: old });
    const data = b.data && typeof b.data === 'object' ? b.data : {};
    if (JSON.stringify(data).length > 400000) fail(413, 'Za dużo danych');
    await store.set(kProg(p.id), { epoch: old.epoch || 0, data, th: String(b.th || old.th || '').slice(0, 20), saved: Date.now() });
    return { ok: true };
  },
  /* rodzic: swój link (+ PIN, jeśli ustawiony) */
  async parentLoad(s, req, b) {
    const par = s.parents.find(x => x.id === b.id);
    if (!par || !tokOk(b.t) || !eqHash(sha(par.token), sha(b.t))) fail(404, 'Link jest nieaktualny. Poproś o nowy.');
    if (par.pinHash) { if (!b.pin) fail(401, 'Podaj PIN', { needPin: true, name: par.name }); await checkPin(s, req, par.pinHash, b.pin); }
    const kids = s.profiles.filter(p => par.kids.includes(p.id));
    return { parent: pubParent(par), profiles: kids, sets: s.sets, deleted: s.deleted, rewards: s.rewards, rules: s.rules, settings: s.settings, progress: await progressOf(kids.map(k => k.id)) };
  },
  async parentSave(s, req, b) {
    const par = s.parents.find(x => x.id === b.id);
    if (!par || !tokOk(b.t) || !eqHash(sha(par.token), sha(b.t))) fail(404, 'Link jest nieaktualny. Poproś o nowy.');
    if (par.pinHash) await checkPin(s, req, par.pinHash, b.pin);
    (b.kids || []).forEach(k => {
      const p = s.profiles.find(x => x.id === k.id && par.kids.includes(x.id)); if (!p) return;
      if (Array.isArray(k.only)) p.only = k.only.filter(idOk).filter(id => s.sets.some(x => x.id === id));
      if (k.name) p.name = String(k.name).slice(0, 30);
      if (k.age) p.age = +k.age || p.age;
      if (k.avatar) p.avatar = String(k.avatar).slice(0, 8);
    });
    if (b.newPin === '') par.pinHash = '';
    else if (pinOk(b.newPin)) par.pinHash = hashPin(s, b.newPin);
    if (b.name) par.name = String(b.name).slice(0, 30);
    await saveSchool(s);
    return { ok: true, parent: pubParent(par) };
  },
};

async function readBody(req) {
  if (req.body !== undefined) return typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const chunks = []; for await (const c of req) chunks.push(c);
  const t = Buffer.concat(chunks).toString('utf8'); return t ? JSON.parse(t) : {};
}
function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
module.exports = async function handler(req, res) {
  try {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    if (!store.ok()) return send(res, 503, { error: 'Serwer nie ma jeszcze bazy danych (Upstash Redis).', noStorage: true, envNames: Object.keys(process.env).filter(n => /KV|REDIS|UPSTASH/i.test(n)) });
    const b = await readBody(req);
    const f = actions[b.action];
    if (!f) return send(res, 400, { error: 'Nieznana akcja' });
    const s = await loadSchool();
    send(res, 200, await f(s, req, b));
  } catch (e) {
    if (e instanceof HttpErr) return send(res, e.code, { error: e.message, ...(e.extra || {}) });
    console.error(e);
    send(res, 500, { error: 'Błąd serwera' });
  }
};
module.exports.config = { maxDuration: 60 };
