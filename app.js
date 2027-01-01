"use strict";
(() => {
// При любой правке файлов страницы поднять VERSION здесь и в sw.js.
const VERSION = "4";
const API = "https://api.github.com";
const DAY_START = 5;            // сутки дневника идут с 5:00 до 5:00
const KEEP_DAYS = 7;            // сколько дней держать в телефоне уже отправленное
const EDIT_WINDOW = 15 * 60e3;  // столько после нажатия запись сама открыта для уточнения
const DOUBLE_TAP = 3000;        // второе нажатие в этом окне считаем случайным
const GAP = { since: "2027-01-02", min: 90, from: 8, to: 22, free: 2 }; // с дня since днём не чаще раза в min минут; до from, после to и первые free за сутки (кофе) свободны

const KINDS = [["cig", "Закурил", "Сигарета"], ["neo", "Neo", "Neo"]];
const REASONS = [["morning", "Утро, кофе"], ["food", "После еды"], ["work", "Работа, перерыв"], ["nerves", "Нервы"], ["bored", "Скука, ожидание"], ["company", "За компанию"], ["drink", "Застолье"], ["bed", "Перед сном"], ["auto", "Просто так"]];
const SCORES = ["зря", "так себе", "норм", "хорошо", "кайф"];
const REASON_NAME = Object.fromEntries(REASONS);

/* ---------- мелочи ---------- */
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, "0");
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOf = t => ymd(new Date(t - DAY_START * 3600e3));
const dm = day => day.split("-").reverse().slice(0, 2).join(".");
const today = () => dayOf(Date.now());
const yesterday = () => dayOf(Date.now() - 864e5);
const hm = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const rnd = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");
const wait = ms => new Promise(r => setTimeout(r, ms));
function el(tag, props, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
}

/* ---------- память телефона ----------
   Всё читается и пишется сразу в localStorage, без копии в переменных: так две открытые вкладки не затирают друг друга. */
const store = {
  get(k, d) { try { const v = localStorage.getItem("knopka." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("knopka." + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem("knopka." + k); } catch (e) { /* нечего стирать */ } }
};
const dev = store.get("dev") || { id: rnd(5), name: "" };
store.set("dev", dev);

/* ---------- записи ----------
   {id, t: мс, day, kind, reason, score, u: когда меняли, del: удалена}; w: ещё не отправлена (только в телефоне). */
const rows = () => store.get("rows", {});
const ownRows = day => Object.values(rows()).filter(r => r.day === day).sort((a, b) => a.t - b.t);
const waitingDays = () => [...new Set(Object.values(rows()).filter(r => r.w).map(r => r.day))].sort();
const waitingCount = () => Object.values(rows()).filter(r => r.w).length;

function add(kind, t) {
  const r = { id: t.toString(36) + rnd(4), t, day: dayOf(t), kind, reason: null, score: null, u: Date.now(), w: 1 };
  const all = rows();
  all[r.id] = r;
  if (store.set("rows", all)) return r;
  toast("Телефон не сохранил запись: память браузера закрыта или заполнена");
  return null;
}

function change(id, patch) {
  const all = rows(), r = all[id];
  if (!r) return;
  Object.assign(r, patch, { u: Math.max(Date.now(), r.u + 1), w: 1 });
  store.set("rows", all);
}

function forgetOld() {
  const edge = dayOf(Date.now() - KEEP_DAYS * 864e5), all = rows(), sha = store.get("sha", {});
  for (const r of Object.values(all)) if (r.day < edge && !r.w) delete all[r.id];
  const left = new Set(Object.values(all).map(r => r.day));
  for (const p of Object.keys(sha)) if (p.startsWith("log/") && p.split("/")[1] < edge && !left.has(p.split("/")[1])) delete sha[p];
  store.set("rows", all);
  store.set("sha", sha);
}

/* ---------- GitHub ---------- */
class Trouble extends Error { constructor(code) { super(code); this.code = code; } }

async function call(method, path, body, access = store.get("access")) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 20000);
  let res;
  try {
    res = await fetch(`${API}/repos/${access.repo}${path}`, {
      method, cache: "no-store", signal: stop.signal,
      keepalive: method === "PUT" && document.hidden,
      headers: { Authorization: `Bearer ${access.key}`, Accept: "application/vnd.github+json", ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body)
    });
    const json = await res.json().catch(() => null);
    if (res.status === 401) throw new Trouble("key");
    if (res.status === 429 || res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after"))) throw new Trouble("busy");
    if (res.status >= 500) throw new Trouble("server");
    return { status: res.status, json };
  } catch (e) {
    throw e instanceof Trouble ? e : new Trouble("offline");
  } finally { clearTimeout(timer); }
}

const encode = o => btoa(Array.from(new TextEncoder().encode(JSON.stringify(o, null, 1) + "\n"), b => String.fromCharCode(b)).join(""));
const decode = s => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0))));

async function getFile(path, access) {
  const r = await call("GET", `/contents/${path}`, null, access);
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Trouble("access");
  try { return { sha: r.json.sha, data: decode(r.json.content) }; } catch (e) { throw new Trouble("file"); }
}

const setSha = (path, sha) => { const all = store.get("sha", {}); if (sha) all[path] = sha; else delete all[path]; store.set("sha", all); };
const clean = ({ w, ...r }) => r;
const validRow = r => r && typeof r.id === "string" && Number.isFinite(r.t) && typeof r.day === "string";

// Из двух версий одной записи остаётся та, что изменена позже.
function mergeOwn(list) {
  const all = rows();
  for (const r of list || []) if (validRow(r) && (!all[r.id] || (r.u || 0) > (all[r.id].u || 0))) all[r.id] = { u: 0, ...clean(r) };
  store.set("rows", all);
}
function markSent(list) {
  const all = rows();
  for (const r of list) if (all[r.id] && all[r.id].u === r.u) delete all[r.id].w;
  store.set("rows", all);
}

// Файл дня пишет только этот телефон. Сохранённый sha гарантирует, что чужая правка не затрётся: GitHub ответит 409.
async function push(day) {
  const path = `log/${day}/${dev.id}.json`;
  for (let i = 0; i < 6; i++) {
    let sha = store.get("sha", {})[path];
    if (!sha) {
      const f = await getFile(path);
      if (f) {
        mergeOwn(f.data.rows);
        setSha(path, sha = f.sha);
        const there = new Map((f.data.rows || []).map(r => [r.id, r.u || 0])), mine = ownRows(day);
        if (mine.every(r => there.get(r.id) === r.u)) { markSent(mine); return; } // прошлая отправка дошла, а ответ потерялся
      }
    }
    const list = ownRows(day);
    const r = await call("PUT", `/contents/${path}`, { message: `${day} ${dev.id}`, content: encode({ v: 1, day, device: dev.id, name: dev.name, rows: list.map(clean) }), ...(sha && { sha }) });
    if (r.status === 200 || r.status === 201) { setSha(path, r.json.content.sha); markSent(list); return; }
    if (r.status !== 409 && r.status !== 422) throw new Trouble("access");
    setSha(path, null);
    await wait(200 * 2 ** i * (0.5 + Math.random()));
  }
  throw new Trouble("busy");
}

let running = false, again = false, trouble = null, editTimer = null;
async function sync() {
  clearTimeout(editTimer);
  if (!store.get("access")) return paint();
  if (running) { again = true; return; }
  running = true;
  paint();
  try {
    const work = async () => { do { again = false; for (const d of waitingDays()) await push(d); } while (again); };
    await (navigator.locks ? navigator.locks.request("knopka-sync", work) : work());
    trouble = null;
  } catch (e) { trouble = e.code || "server"; }
  running = false;
  paint();
}
// Уточнения (повод, оценка) копим чуть-чуть, чтобы не слать каждое касание отдельно.
const syncSoon = () => { clearTimeout(editTimer); editTimer = setTimeout(sync, 1500); };

// Забрать записи за сегодня и вчера с других телефонов и свои правки, сделанные в репозитории.
async function pullDay(day, old) {
  const dir = await call("GET", `/contents/log/${day}`), fresh = {};
  const files = dir.status === 200 && Array.isArray(dir.json) ? dir.json.filter(f => f.name.endsWith(".json")) : [];
  for (const f of files) {
    const path = `log/${day}/${f.name}`;
    if (f.name === dev.id + ".json") {
      if (store.get("sha", {})[path] === f.sha) continue;
      const got = await getFile(path);
      if (got) { mergeOwn(got.data.rows); setSha(path, got.sha); }
    } else if (old[f.name] && old[f.name].sha === f.sha) fresh[f.name] = old[f.name];
    else { const got = await getFile(path); if (got) fresh[f.name] = { sha: got.sha, name: got.data.name, rows: (got.data.rows || []).filter(validRow) }; }
  }
  return fresh;
}
async function pull() {
  if (!store.get("access")) return;
  const old = store.get("foreign", {}), days = [today(), yesterday()];
  try {
    const fresh = {};
    for (const d of days) fresh[d] = await pullDay(d, old[d] || {});
    store.set("foreign", fresh);
  } catch (e) { if (e.code === "key" || e.code === "access") trouble = e.code; }
  paint();
}

/* ---------- экран ---------- */
let open = null, toastTimer = null;

const visible = day => {
  const foreign = Object.values(store.get("foreign", {})[day] || {}).flatMap(f => f.rows.map(r => ({ ...r, foreign: f.name || "другой телефон" })));
  const own = rows();
  return [...Object.values(own).filter(r => r.day === day), ...foreign.filter(r => !own[r.id])].filter(r => !r.del).sort((a, b) => b.t - a.t);
};

function toast(text) {
  $("toast").textContent = text;
  $("toast").setAttribute("data-on", "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").removeAttribute("data-on"), 3500);
}

function ago(t) {
  const m = Math.floor((Date.now() - t) / 60e3);
  if (m < 1) return "только что";
  return m < 60 ? `${m} мин назад` : `${Math.floor(m / 60)} ч ${m % 60} мин назад`;
}

// Ближайшее время по правилу промежутка или null, если сейчас оно не действует. Neo считается наравне с сигаретой.
function nextAt(list) {
  const now = new Date(), h = now.getHours();
  if (today() < GAP.since || h < GAP.from || h >= GAP.to || list.length < GAP.free) return null;
  const last = Math.floor(list[0].t / 60e3) * 60e3; // по минутам, как на экране
  return Math.min(last + GAP.min * 60e3, new Date(now).setHours(GAP.to, 0, 0, 0));
}

function line(r) {
  const label = el("span", {}, r.reason ? REASON_NAME[r.reason] || r.reason : "Повод не указан");
  if (r.kind === "neo") label.append(el("span", { className: "tag", textContent: "Neo" }));
  if (r.foreign) label.append(el("span", { className: "tag", textContent: r.foreign }));
  const box = el(r.foreign ? "div" : "button", { className: r.foreign ? "other" : "" }, el("span", { className: "t", textContent: hm(r.t) }), label, el("span", { className: "s", textContent: r.score || "·" }));
  if (!r.foreign) box.addEventListener("click", () => { show(r.id); $("edit").scrollIntoView({ block: "nearest" }); });
  return el("li", {}, box);
}
const fill = (ul, list) => ul.replaceChildren(...(list.length ? list.map(line) : [el("li", { className: "empty", textContent: "Пока пусто" })]));

const neoCount = list => list.filter(r => r.kind === "neo").length;
const plusNeo = list => neoCount(list) ? `, ещё Neo: ${neoCount(list)}` : "";

function paint() {
  const day = today(), prev = yesterday(), list = visible(day);
  const night = new Date().getHours() < DAY_START; // после полуночи идут ещё прошлые сутки: пишем дату вместо «сегодня»
  $("n").textContent = list.length - neoCount(list);
  $("nsub").textContent = (night ? `за ${dm(day)}` : "сегодня") + plusNeo(list);
  $("tsum").textContent = night ? `За ${dm(day)}, сутки до ${DAY_START}:00` : `Сегодня, ${dm(day)}`;
  $("last").textContent = list.length ? `последняя в ${hm(list[0].t)}, ${ago(list[0].t)}` : "";
  const next = nextAt(list);
  $("next").textContent = next === null ? "" : Date.now() < next ? `следующая не раньше ${hm(next)}` : "промежуток выдержан";
  fill($("today"), list);
  const y = visible(prev);
  $("yday").hidden = !y.length;
  $("ysum").textContent = `${night ? "За" : "Вчера,"} ${dm(prev)}: ${y.length - neoCount(y)}${plusNeo(y)}`;
  fill($("ylist"), y);

  const n = waitingCount(), access = store.get("access");
  const why = { offline: "нет связи, уйдёт само", key: "ключ не подходит или истёк, введи новый", access: "ключ не даёт писать в репозиторий", busy: "GitHub занят, попробую ещё", server: "GitHub не отвечает, попробую ещё", file: "файл дня в репозитории повреждён" }[trouble];
  let s, warn = false;
  if (!access) { s = n ? `Ключ не введён, записей только в телефоне: ${n}` : "Ключ не введён"; warn = n > 0; }
  else if (n && running) s = `Отправляю: ${n}`;
  else if (n) { s = `Не отправлено: ${n}` + (why ? ` (${why})` : ""); warn = !!trouble; }
  else if (trouble === "key" || trouble === "access") { s = why[0].toUpperCase() + why.slice(1); warn = true; }
  else s = "Всё отправлено";
  $("state").textContent = s;
  $("state").toggleAttribute("data-warn", warn);
}

/* уточнение записи */
const chips = (box, items, cls, get, set) => box.replaceChildren(...items.map(([v, text, small]) => {
  const b = el("button", { className: cls, type: "button" }, String(text));
  if (small) b.append(el("small", { textContent: small }));
  b.setAttribute("aria-pressed", String(get === v));
  b.addEventListener("click", () => set(get === v ? null : v));
  return b;
}));

function show(id) {
  const r = id && rows()[id];
  open = r && !r.del ? id : null;
  $("edit").hidden = !open;
  if (!open) return;
  const upd = patch => { change(id, patch); show(id); paint(); syncSoon(); };
  $("etitle").textContent = `Записано ${hm(r.t)}`;
  chips($("ereasons"), REASONS, "", r.reason, reason => upd({ reason }));
  chips($("escores"), SCORES.map((s, i) => [i + 1, i + 1, s]), "", r.score, score => upd({ score }));
  chips($("ekinds"), KINDS.map(([k, , name]) => [k, name]), "pick", r.kind, kind => kind && upd({ kind }));
  if ($("etime").value !== hm(r.t)) $("etime").value = hm(r.t);
  $("eask").replaceChildren();
  $("edel").removeAttribute("data-arm");
  $("edel").textContent = "Удалить";
}

// Ближайший прошедший момент с таким временем в сутках дневника day (или сутками раньше, если оно ещё не наступило).
function moment(value, day) {
  const [h, m] = value.split(":").map(Number), [y, mo, d] = day.split("-").map(Number);
  let t = new Date(y, mo - 1, d + (h < DAY_START ? 1 : 0), h, m).getTime();
  if (t > Date.now()) t = new Date(y, mo - 1, d - (h < DAY_START ? 0 : 1), h, m).getTime();
  return t;
}
const saidDay = t => dayOf(t) === today() ? "" : `, сутки за ${dm(dayOf(t))}`;

// Такое время сегодня ещё не наступило: либо это вчерашняя, либо промах в барабане. Молча не решаем, спрашиваем.
const notYet = t => dayOf(t) !== today() && ymd(new Date(t)) !== ymd(new Date());
function ask(box, t, yes) {
  const ok = el("button", { type: "button", className: "main", textContent: "Да, вчера" });
  ok.addEventListener("click", () => { box.replaceChildren(); yes(); });
  box.replaceChildren(el("span", { textContent: `${hm(t)} сегодня ещё не наступило. Это было вчера, ${dm(ymd(new Date(t)))}? Если нет, поправь время.` }), ok);
}

function retime(id, value, sure) {
  const r = rows()[id];
  $("eask").replaceChildren();
  if (!r || !value || value === hm(r.t)) return;
  const t = moment(value, r.day), day = dayOf(t);
  if (day !== r.day && notYet(t) && !sure) return ask($("eask"), t, () => retime(id, value, true));
  if (day === r.day) change(id, { t });
  else { // другие сутки лежат в другом файле: старую запись удаляем, новую заводим там
    const n = add(r.kind, t);
    if (!n) return;
    change(n.id, { reason: r.reason, score: r.score });
    change(id, { del: true });
    id = n.id;
    toast(`Перенёс на ${hm(t)}${saidDay(t)}`);
  }
  show(id); paint(); syncSoon();
}

function tap(kind) {
  const now = Date.now(), last = Object.values(rows()).filter(r => !r.del).sort((a, b) => b.u - a.u)[0];
  if (last && last.kind === kind && now - last.t < DOUBLE_TAP && now >= last.t) return toast("Уже записал");
  const r = add(kind, now);
  if (!r) return;
  if (navigator.vibrate) navigator.vibrate(30);
  show(r.id); paint(); sync();
  scrollTo({ top: 0 });
}

$("bar").append(...KINDS.map(([k, text]) => { const b = el("button", { type: "button", textContent: text }); b.addEventListener("click", () => tap(k)); return b; }));
$("done").addEventListener("click", () => { show(null); sync(); });
$("etime").addEventListener("change", e => retime(open, e.target.value));
$("edel").addEventListener("click", e => {
  const b = e.currentTarget;
  if (!b.hasAttribute("data-arm")) { b.setAttribute("data-arm", ""); b.textContent = "Точно удалить?"; return; }
  change(open, { del: true });
  show(null); paint(); sync();
});
$("missed").addEventListener("click", () => {
  const f = $("missedform");
  f.hidden = !f.hidden;
  $("missed").setAttribute("aria-expanded", String(!f.hidden));
  $("mask").replaceChildren();
  if (!f.hidden) $("mtime").focus();
});
function addMissed(t) {
  const r = add("cig", t);
  if (!r) return;
  $("missedform").hidden = true;
  $("missed").setAttribute("aria-expanded", "false");
  $("mtime").value = "";
  toast(`Записал ${hm(t)}${saidDay(t)}`);
  show(r.id); paint(); sync();
}
$("missedform").addEventListener("submit", e => {
  e.preventDefault();
  const t = moment($("mtime").value, today());
  if (notYet(t)) ask($("mask"), t, () => addMissed(t));
  else addMissed(t);
});
$("mtime").addEventListener("input", () => $("mask").replaceChildren());

/* настройка */
const mark = (id, ok, text) => { $(id).textContent = text; $(id).dataset.ok = ok ? "1" : "0"; };

async function check() {
  fetch(`${API}/rate_limit`, { cache: "no-store" })
    .then(() => mark("c-api", true, "GitHub: доступен"), () => mark("c-api", false, navigator.onLine ? "GitHub: на этом телефоне не открывается" : "GitHub: сейчас нет связи"));
  const probe = store.set("probe", 1) && store.get("probe") === 1;
  store.del("probe");
  mark("c-mem", probe, probe ? "Память телефона: записи сохраняются" : "Память телефона: закрыта, записи пропадут");
  if (!("serviceWorker" in navigator)) return mark("c-off", false, "Работа без связи: здесь не будет. Похоже, страница открыта внутри другого приложения, открой её в Safari или Chrome");
  const ready = await Promise.race([navigator.serviceWorker.ready.then(() => true), wait(10000)]);
  mark("c-off", ready, ready ? "Работа без связи: готова" : "Работа без связи: не включилась, открой страницу ещё раз");
}

function setup(on) {
  $("setup").hidden = !on;
  $("gear").setAttribute("aria-expanded", String(on));
  if (!on) return;
  const access = store.get("access");
  $("keyed").hidden = !access;
  $("reponow").textContent = access ? access.repo : "";
  $("tab").hidden = !!access || navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
  $("devname").value = dev.name;
  if (!$("repo").value) $("repo").value = access ? access.repo : `${location.hostname.split(".")[0]}/knopka-data`;
  repoChanged();
  check();
}
function repoChanged() {
  const [owner, name] = $("repo").value.trim().split("/");
  $("reponame").textContent = name || "репозиторий для записей";
  $("mkkey").href = "https://github.com/settings/personal-access-tokens/new?" + new URLSearchParams({ name: "knopka-" + dev.id, target_name: owner, expires_in: "366", contents: "write" });
}

async function saveKey() {
  const access = { repo: $("repo").value.trim(), key: $("key").value.replace(/\s+/g, "") };
  if (!/^[\w.-]+\/[\w.-]+$/.test(access.repo)) return "Репозиторий пишется так: владелец/название.";
  if (/^gh[a-z]_/.test(access.key)) return "Это ключ старого вида, он открывает все репозитории сразу. Нужен Fine-grained, начинается с github_pat_.";
  if (!/^github_pat_\w+$/.test(access.key)) return "Это не похоже на ключ: он начинается с github_pat_.";
  try {
    const repo = await call("GET", "", null, access);
    if (repo.status !== 200) return "Ключ не видит этот репозиторий. Проверь, что он выбран в Repository access.";
    if (!repo.json.private) return "Этот репозиторий открыт всем, записи туда не отправлю. Сделай его закрытым.";
    dev.name = $("devname").value.trim();
    const path = `devices/${dev.id}.json`, was = await getFile(path, access);
    const put = await call("PUT", `/contents/${path}`, { message: `device ${dev.id}`, content: encode({ id: dev.id, name: dev.name }), ...(was && { sha: was.sha }) }, access);
    if (put.status !== 200 && put.status !== 201) return "Ключ только читает. Нужно право Contents: Read and write.";
  } catch (e) {
    return { offline: "Нет связи с GitHub, попробуй ещё раз.", key: "GitHub не принял ключ: скопирован не целиком или уже отозван." }[e.code] || "GitHub сейчас не отвечает, попробуй чуть позже.";
  }
  if (!store.set("access", access) || !store.set("dev", dev)) return "Телефон не сохранил ключ: память браузера закрыта.";
  if (access.repo !== store.get("shaRepo")) { store.set("sha", {}); store.set("shaRepo", access.repo); }
  return "";
}

$("gear").addEventListener("click", () => setup($("setup").hidden));
$("repo").addEventListener("input", repoChanged);
$("keyform").addEventListener("submit", async e => {
  e.preventDefault();
  $("savekey").disabled = true;
  $("keymsg").textContent = "";
  const problem = await saveKey();
  $("savekey").disabled = false;
  $("keymsg").textContent = problem;
  if (problem) return;
  $("key").value = "";
  trouble = null;
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  toast("Ключ подошёл, можно пользоваться");
  setup(false);
  await sync();
  pull();
});
$("forget").addEventListener("click", () => { store.del("access"); trouble = null; toast("Ключ стёрт с телефона"); setup(true); paint(); });

/* ---------- запуск ---------- */
$("ver").textContent = VERSION;
$("devid").textContent = dev.id;
store.del("others"); // так до версии 3 назывались записи с других телефонов
forgetOld();
paint();
{
  const r = Object.values(rows()).filter(x => !x.del).sort((a, b) => b.t - a.t)[0];
  if (r && Date.now() - r.t < EDIT_WINDOW && !(r.reason && r.score)) show(r.id);
}
setup(!store.get("access"));
sync().then(pull);

let stale = false;
if ("serviceWorker" in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(() => { /* check() покажет, что без связи не откроется */ });
  navigator.serviceWorker.addEventListener("controllerchange", () => { stale = had; });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { if (waitingCount()) sync(); return; }
  if (stale) return location.reload();
  if (open && Date.now() - (rows()[open] || { t: 0 }).t > EDIT_WINDOW) show(null);
  paint();
  sync().then(pull);
  if ("serviceWorker" in navigator) navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => { /* нет связи */ });
});
addEventListener("online", () => sync().then(pull));
addEventListener("storage", () => paint());
setInterval(() => { paint(); if (waitingCount() && trouble !== "key" && !document.hidden) sync(); }, 30000);
})();
