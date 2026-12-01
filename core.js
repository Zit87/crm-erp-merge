'use strict';
const BASE = process.env.SOURCE_BASE || 'https://test.ooobs.ru/api/v3';
const MIN_AMOUNT = 200;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- загрузка ----------
async function getPage(src, page, token) {
  const tries = 6;
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${BASE}/${src}?page=${page}`, { headers: { 'X-Auth-Token': token } });
      if (res.ok) return await res.json();
      if (res.status !== 429 && res.status < 500) {
        const e = new Error(`${src} page ${page}: HTTP ${res.status}`);
        e.fatal = true;
        throw e;
      }
      lastErr = new Error(`${src} page ${page}: HTTP ${res.status}`);
      const ra = Number(res.headers.get('retry-after'));
      await sleep(ra > 0 ? ra * 1000 : 300 * 2 ** i);
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
      await sleep(300 * 2 ** i);
    }
  }
  throw lastErr;
}

async function fetchAll(src, token, concurrency = 4) {
  const first = await getPage(src, 1, token);
  const totalPages = Number(first.total_pages) || 1;
  const pages = { 1: first.items || [] };
  let next = 2;
  async function worker() {
    while (next <= totalPages) {
      const p = next++;
      pages[p] = (await getPage(src, p, token)).items || [];
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, totalPages) }, worker));
  const items = [];
  for (let p = 1; p <= totalPages; p++) items.push(...(pages[p] || []));
  return { items, total: first.total, totalPages };
}

// ---------- нормализация ----------
function normPhone(v) {
  if (v == null) return null;
  const d = String(v).replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) return '+7' + d.slice(1);
  if (d.length === 10) return '+7' + d;
  return null;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function normEmail(v) {
  if (v == null) return null;
  const e = String(v).trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
}
const toArr = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const ts = (x) => {
  const t = Date.parse(x);
  return Number.isNaN(t) ? -Infinity : t;
};

function toRecords(crmItems, erpItems) {
  const recs = [];
  let dropped = 0;
  const push = (r) => {
    r.phones = [...new Set(r.phones.map(normPhone).filter(Boolean))];
    r.emails = [...new Set(r.emails.map(normEmail).filter(Boolean))];
    if (r.spam || (!r.phones.length && !r.emails.length)) dropped++;
    else recs.push(r);
  };
  for (const x of crmItems) {
    push({
      source: 'crm',
      name: x.name,
      phones: toArr(x.phone),
      emails: toArr(x.email),
      amount: num(x.amount),
      t: ts(x.updated_at),
      spam: String(x.status || '').trim().toLowerCase() === 'spam',
    });
  }
  for (const x of erpItems) {
    const c = x.contacts || {};
    push({
      source: 'erp',
      name: x.full_name,
      phones: toArr(c.phones),
      emails: toArr(c.emails),
      amount: num(x.balance),
      t: ts(x.changed),
      spam: false,
    });
  }
  return { recs, dropped };
}

// ---------- union-find ----------
class DSU {
  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[Math.max(a, b)] = Math.min(a, b); }
}
const keysOf = (r) => [...r.phones, ...r.emails];

// Контакт — служебный, если он связывает 3+ РАЗНЫХ клиентов.
// «Разные» считаем так: убираем все контакты-кандидаты (встречаются в 3+ записях),
// собираем компоненты по остальным контактам и смотрим, в скольких разных
// компонентах лежат записи кандидата. Дубли одного человека (общий телефон
// у CRM+1С+ещё одной копии) при этом не считаются ловушкой.
function findShared(recs) {
  const cnt = new Map();
  recs.forEach((r) => keysOf(r).forEach((k) => cnt.set(k, (cnt.get(k) || 0) + 1)));
  const cand = new Set([...cnt].filter(([, c]) => c >= 3).map(([k]) => k));
  if (!cand.size) return new Set();

  const d = new DSU(recs.length);
  const first = new Map();
  recs.forEach((r, i) => keysOf(r).forEach((k) => {
    if (cand.has(k)) return;
    if (first.has(k)) d.union(first.get(k), i); else first.set(k, i);
  }));
  const shared = new Set();
  for (const k of cand) {
    const comps = new Set();
    recs.forEach((r, i) => { if (keysOf(r).includes(k)) comps.add(d.find(i)); });
    if (comps.size >= 3) shared.add(k);
  }
  return shared;
}

function merge(recs, dropped, crmFetched, erpFetched) {
  const shared = findShared(recs);
  const d = new DSU(recs.length);
  const first = new Map();
  recs.forEach((r, i) => keysOf(r).forEach((k) => {
    if (shared.has(k)) return;
    if (first.has(k)) d.union(first.get(k), i); else first.set(k, i);
  }));
  const groups = new Map();
  recs.forEach((r, i) => {
    const root = d.find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(r);
  });
  const clients = [...groups.values()].map((g) => {
    const latest = g.reduce((a, b) => (b.t > a.t ? b : a));
    const phones = new Set(), emails = new Set(), sources = new Set();
    let amount = 0;
    for (const r of g) {
      r.phones.filter((p) => !shared.has(p)).forEach((p) => phones.add(p));
      r.emails.filter((e) => !shared.has(e)).forEach((e) => emails.add(e));
      sources.add(r.source);
      amount += r.amount;
    }
    return {
      name: latest.name,
      phones: [...phones].sort(),
      emails: [...emails].sort(),
      amount: Math.round(amount * 100) / 100,
      sources: [...sources].sort(),
    };
  });
  clients.sort((a, b) => (a.phones[0] || a.emails[0] || '').localeCompare(b.phones[0] || b.emails[0] || ''));
  // duplicates_merged считается ДО правила о «мелочёвке»
  const duplicatesMerged = recs.length - clients.length;
  // Правило клиента: не выводим клиентов с итоговой суммой < 200
  const kept = clients.filter((c) => c.amount >= MIN_AMOUNT);
  return {
    result: {
      clients: kept,
      stats: {
        crm_fetched: crmFetched,
        erp_fetched: erpFetched,
        records_dropped: dropped,
        duplicates_merged: duplicatesMerged,
        unique_clients: kept.length,
      },
    },
    shared: [...shared].sort(),
  };
}

async function build(token) {
  const [crm, erp] = await Promise.all([fetchAll('crm', token), fetchAll('erp', token)]);
  const { recs, dropped } = toRecords(crm.items, erp.items);
  const out = merge(recs, dropped, crm.items.length, erp.items.length);
  out.meta = { crm_total: crm.total, erp_total: erp.total };
  return out;
}

module.exports = { build, toRecords, merge, normPhone, normEmail, findShared };
