// Проверка страницы в настоящем Chromium с поддельным GitHub.
// Запуск: npm i --no-save playwright && npx playwright install chromium && node --test tests/knopka.test.mjs   (нужен openssl)
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || "playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = "https://nickglasgo.github.io/knopka/";
const KEY = "github_pat_TEST123";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

const git = { files: new Map(), puts: 0, readonly: false, private: true, revoked: false, loseReply: false, down: false, auth: [] };
const blob = s => createHash("sha1").update(s).digest("hex");
const file = p => JSON.parse(git.files.get(p));
const logs = () => [...git.files.keys()].filter(p => p.startsWith("log/"));
const allRows = () => logs().flatMap(p => file(p).rows);

let server, proxy, browser;

function api(req, res, body) {
  const url = new URL(req.url, "https://api.github.com");
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "ETag, X-RateLimit-Remaining, Retry-After" };
  const send = (status, json) => { res.writeHead(status, { "Content-Type": "application/json", ...cors }); res.end(JSON.stringify(json)); };
  if (req.method === "OPTIONS") {
    res.writeHead(204, { ...cors, "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE", "Access-Control-Allow-Headers": "Authorization, Content-Type, If-Match, If-None-Match, X-Requested-With" });
    return res.end();
  }
  if (git.down) return req.socket.destroy();
  if (url.pathname === "/rate_limit") return send(200, {});
  git.auth.push(req.headers.authorization);
  if (git.revoked || req.headers.authorization !== `Bearer ${KEY}`) return send(401, { message: "Bad credentials" });
  const m = url.pathname.match(/^\/repos\/nickglasgo\/knopka-data(?:\/contents\/(.+))?$/i);
  if (!m) return send(404, { message: "Not Found" });
  if (!m[1]) return send(200, { private: git.private });
  const path = decodeURIComponent(m[1]);
  if (req.method === "GET") {
    if (git.files.has(path)) { const s = git.files.get(path); return send(200, { sha: blob(s), content: Buffer.from(s).toString("base64").replace(/(.{60})/g, "$1\n") }); }
    const dir = [...git.files.keys()].filter(p => p.startsWith(path + "/"));
    return dir.length ? send(200, dir.map(p => ({ name: p.slice(path.length + 1), sha: blob(git.files.get(p)) }))) : send(404, { message: "Not Found" });
  }
  if (git.readonly) return send(403, { message: "Resource not accessible by personal access token" });
  const put = JSON.parse(body), was = git.files.get(path);
  if (was !== undefined && !put.sha) return send(422, { message: "\"sha\" wasn't supplied." });
  if (was !== undefined && put.sha !== blob(was)) return send(409, { message: "does not match" });
  const text = Buffer.from(put.content, "base64").toString("utf8");
  git.files.set(path, text);
  git.puts++;
  if (git.loseReply) { git.down = true; return req.socket.destroy(); }
  send(was === undefined ? 201 : 200, { content: { sha: blob(text) } });
}

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), "knopka-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" });
  server = https.createServer({ key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) }, (req, res) => {
    let body = "";
    req.on("data", d => body += d).on("end", () => {
      if (req.headers.host.startsWith("api.github.com")) return api(req, res, body);
      const p = new URL(req.url, PAGE).pathname.replace(/^\/knopka\//, "") || "index.html", f = join(root, p);
      if (!existsSync(f)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": MIME[extname(f)] || "text/plain", "Cache-Control": "max-age=600" });
      res.end(readFileSync(f));
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  // Любой адрес, который откроет браузер, прокси заворачивает на этот же сервер: в интернет проверка не ходит.
  proxy = http.createServer().on("connect", (req, socket) => {
    const up = net.connect(server.address().port, "127.0.0.1", () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); up.pipe(socket).pipe(up); });
    up.on("error", () => socket.destroy()); socket.on("error", () => up.destroy());
  });
  await new Promise(r => proxy.listen(0, "127.0.0.1", r));
  browser = await chromium.launch({ proxy: { server: `http://127.0.0.1:${proxy.address().port}` }, args: ["--ignore-certificate-errors"] });
});
after(async () => { await browser.close(); for (const s of [proxy, server]) { s.closeAllConnections(); s.close(); } });
beforeEach(() => { Object.assign(git, { files: new Map(), puts: 0, readonly: false, private: true, revoked: false, loseReply: false, down: false, auth: [] }); });

async function phone(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, timezoneId: "Europe/Minsk", locale: "ru-RU", hasTouch: true, isMobile: true, ...opts });
  const page = await ctx.newPage();
  page.problems = [];
  page.on("pageerror", e => page.problems.push(String(e)));
  page.on("console", m => { if (m.type() === "error" && /Content Security|Refused/.test(m.text())) page.problems.push(m.text()); });
  if (opts.at) await page.clock.install({ time: new Date(opts.at) });
  await page.goto(PAGE);
  return { ctx, page };
}
async function giveKey(page, name = "Рабочий", key = KEY) {
  if (await page.locator("#setup").isHidden()) await page.click("#gear");
  await page.fill("#devname", name);
  await page.fill("#key", key);
  await page.click("#savekey");
}
const state = (page, re) => page.waitForFunction(s => new RegExp(s).test(document.getElementById("state").textContent), re.source);
const smoke = page => page.click("#bar button:first-child");
const later = page => page.evaluate(() => { // сдвинуть прошлые записи назад, чтобы не ждать паузу между нажатиями
  const r = JSON.parse(localStorage["knopka.rows"]);
  for (const x of Object.values(r)) x.t -= 60e3;
  localStorage["knopka.rows"] = JSON.stringify(r);
});

test("версии в app.js и sw.js совпадают", () => {
  const v = f => readFileSync(join(root, f), "utf8").match(/const VERSION = "(.+?)"/)[1];
  assert.equal(v("app.js"), v("sw.js"));
});

test("без ключа: проверки проходят, запись ждёт в телефоне, наружу ничего не уходит", async () => {
  const { ctx, page } = await phone();
  await page.waitForSelector('#c-api[data-ok="1"]');
  await page.waitForSelector('#c-off[data-ok="1"]');
  await page.waitForSelector('#c-mem[data-ok="1"]');
  await smoke(page);
  await state(page, /только в телефоне: 1/);
  assert.equal(git.auth.length, 0);
  await giveKey(page);
  await state(page, /Всё отправлено/);
  assert.equal(allRows().length, 1);
  assert.deepEqual(page.problems, []);
  await ctx.close();
});

test("одно нажатие, потом повод и оценка: одна запись с полями дневника", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await state(page, /Всё отправлено/);
  await smoke(page);
  await page.click("text=Нервы");
  await page.click("#escores button:nth-child(3)");
  await state(page, /Всё отправлено/);
  await page.waitForTimeout(1800);
  await state(page, /Всё отправлено/);
  const [r, ...rest] = allRows();
  assert.equal(rest.length, 0);
  assert.equal(r.kind, "cig"); assert.equal(r.reason, "nerves"); assert.equal(r.score, 3);
  assert.ok(Math.abs(r.t - Date.now()) < 20000);
  assert.ok(!("w" in r));
  assert.equal(await page.textContent("#n"), "1");
  await ctx.close();
});

test("случайное двойное нажатие не даёт двух записей, Neo считается отдельно", async () => {
  const { ctx, page } = await phone();
  await smoke(page); await smoke(page);
  await page.click("#bar button:last-child");
  assert.equal(await page.textContent("#n"), "1");
  assert.match(await page.textContent("#nsub"), /Neo: 1/);
  await ctx.close();
});

test("без связи: страница открывается, записи копятся и уходят сами", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await state(page, /Всё отправлено/);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await ctx.setOffline(true);
  await page.reload();
  await smoke(page); await later(page); await smoke(page);
  await state(page, /Не отправлено: 2.*нет связи/);
  await page.reload();
  await state(page, /Не отправлено: 2/);
  assert.equal(logs().length, 0);
  await ctx.setOffline(false);
  await state(page, /Всё отправлено/);
  assert.equal(allRows().length, 2);
  assert.deepEqual(page.problems, []);
  await ctx.close();
});

test("GitHub записал, а ответ не дошёл: повтор не даёт дубля", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await state(page, /Всё отправлено/);
  git.loseReply = true;
  await smoke(page);
  await state(page, /Не отправлено: 1/);
  assert.equal(allRows().length, 1); // в репозитории уже есть, телефон об этом не знает
  const puts = git.puts;
  git.loseReply = git.down = false;
  await page.evaluate(() => dispatchEvent(new Event("online")));
  await state(page, /Всё отправлено/);
  assert.equal(allRows().length, 1);
  assert.equal(git.puts, puts);
  await ctx.close();
});

test("два телефона пишут в разные файлы и видят записи друг друга", async () => {
  const a = await phone(), b = await phone();
  await giveKey(a.page, "Рабочий"); await giveKey(b.page, "Личный");
  await state(a.page, /Всё отправлено/); await state(b.page, /Всё отправлено/);
  await Promise.all([smoke(a.page), smoke(b.page)]);
  await state(a.page, /Всё отправлено/); await state(b.page, /Всё отправлено/);
  assert.equal(logs().length, 2);
  await a.page.reload();
  await a.page.waitForFunction(() => document.getElementById("n").textContent === "2");
  assert.match(await a.page.textContent("#today"), /Личный/);
  await a.ctx.close(); await b.ctx.close();
});

test("правка в репозитории не затирается следующей записью", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await smoke(page);
  await state(page, /Всё отправлено/);
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage["knopka.rows"])).every(r => !r.w));
  const p = logs()[0], f = file(p);
  f.rows[0].reason = "food"; f.rows[0].u += 1;
  git.files.set(p, JSON.stringify(f));
  await later(page);
  await smoke(page);
  await page.waitForFunction(() => document.getElementById("n").textContent === "2");
  await state(page, /Всё отправлено/);
  assert.deepEqual(allRows().map(r => r.reason).sort(), ["food", null]);
  await ctx.close();
});

test("удаление остаётся пометкой и не возвращается", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await smoke(page);
  await state(page, /Всё отправлено/);
  await page.click("#edel"); await page.click("#edel");
  await page.waitForFunction(() => document.getElementById("n").textContent === "0");
  await state(page, /Всё отправлено/);
  await page.reload();
  await page.waitForTimeout(500);
  assert.equal(await page.textContent("#n"), "0");
  assert.deepEqual(allRows().map(r => r.del), [true]);
  await ctx.close();
});

test("плохие ключи: понятный отказ, ключ не сохраняется", async () => {
  const { ctx, page } = await phone();
  const msg = async re => { await page.waitForFunction(s => new RegExp(s).test(document.getElementById("keymsg").textContent), re.source); assert.equal(await page.evaluate(() => localStorage["knopka.access"]), undefined); };
  await giveKey(page, "Р", "ghp_abc"); await msg(/старого вида/);
  await giveKey(page, "Р", "github_pat_WRONG"); await msg(/не принял ключ/);
  git.readonly = true; await giveKey(page); await msg(/только читает/);
  git.readonly = false; git.private = false; await giveKey(page); await msg(/открыт всем/);
  await ctx.close();
});

test("отозванный ключ: запись остаётся в телефоне, видно причину", async () => {
  const { ctx, page } = await phone();
  await giveKey(page);
  await state(page, /Всё отправлено/);
  git.revoked = true;
  await smoke(page);
  await state(page, /Не отправлено: 1.*ключ не подходит/);
  git.revoked = false;
  await giveKey(page).catch(() => {});
  await state(page, /Всё отправлено/);
  assert.equal(allRows().length, 1);
  await ctx.close();
});

test("сутки с 5:00: пропущенная в 4:30 и в 23:10 попадает во вчера", async () => {
  const { ctx, page } = await phone({ at: "2026-12-22T07:00:00+03:00" });
  for (const v of ["04:30", "23:10", "06:15"]) {
    await page.click("#missed"); await page.fill("#mtime", v); await page.click("#missedform button");
    if (v === "23:10") await page.click("#mask button");
  }
  const got = await page.evaluate(() => Object.values(JSON.parse(localStorage["knopka.rows"])).map(r => [r.day, r.t]).sort((a, b) => a[1] - b[1]));
  assert.deepEqual(got, [
    ["2026-12-21", Date.parse("2026-12-21T23:10:00+03:00")],
    ["2026-12-21", Date.parse("2026-12-22T04:30:00+03:00")],
    ["2026-12-22", Date.parse("2026-12-22T06:15:00+03:00")]
  ]);
  assert.equal(await page.textContent("#ysum"), "Вчера, 21.12: 2");
  // перенос времени в другие сутки не оставляет дубля
  await page.click("#today button"); await page.fill("#etime", "22:00"); await page.dispatchEvent("#etime", "change");
  assert.equal(await page.textContent("#n"), "1"); // пока не подтвердил, запись на месте
  await page.click("#eask button");
  assert.equal(await page.textContent("#ysum"), "Вчера, 21.12: 3");
  assert.equal(await page.textContent("#n"), "0");
  await ctx.close();
});

test("«Забыл отметить» со временем из будущего спрашивает, а не пишет молча во вчера", async () => {
  const { ctx, page } = await phone({ at: "2026-12-22T10:41:20+03:00" });
  const count = () => page.evaluate(() => Object.keys(JSON.parse(localStorage["knopka.rows"] || "{}")).length);
  await page.click("#missed"); await page.fill("#mtime", "10:48"); await page.click("#missedform button");
  assert.match(await page.textContent("#mask"), /10:48 сегодня ещё не наступило.*вчера, 21\.12/);
  assert.equal(await count(), 0);
  await page.fill("#mtime", "09:48");
  assert.equal(await page.textContent("#mask"), "");
  await page.click("#missedform button");
  assert.equal(await count(), 1);
  assert.equal(await page.textContent("#n"), "1");
  await ctx.close();
});

test("ночью 23:10 относится к идущим суткам без вопроса, а 03:00 при 02:10 спрашивает", async () => {
  const { ctx, page } = await phone({ at: "2026-12-23T02:10:00+03:00" });
  await page.click("#missed"); await page.fill("#mtime", "23:10"); await page.click("#missedform button");
  assert.equal(await page.textContent("#n"), "1");
  assert.equal(await page.textContent("#nsub"), "за 22.12");
  assert.equal(await page.textContent("#tsum"), "За 22.12, сутки до 5:00");
  await page.click("#missed"); await page.fill("#mtime", "03:00"); await page.click("#missedform button");
  assert.match(await page.textContent("#mask"), /03:00 сегодня ещё не наступило/);
  await ctx.close();
});

test("«Вчера» считает записи всех источников, Neo отдельно, и без связи тоже", async () => {
  const row = (id, day, time, kind) => ({ id, day, t: Date.parse(`${day}T${time}:00+03:00`), kind, reason: null, score: null, u: 1 });
  git.files.set("log/2026-12-22/chat.json", JSON.stringify({ name: "Из чата", rows: [row("a", "2026-12-22", "06:00", "cig"), row("b", "2026-12-22", "06:40", "cig"), row("c", "2026-12-22", "08:00", "neo"), { ...row("d", "2026-12-22", "09:00", "cig"), del: true }] }));
  const { ctx, page } = await phone({ at: "2026-12-23T07:00:00+03:00" });
  await giveKey(page);
  await page.waitForFunction(() => document.getElementById("ysum").textContent === "Вчера, 22.12: 2, ещё Neo: 1");
  await smoke(page);
  await state(page, /Всё отправлено/);
  assert.equal(await page.textContent("#n"), "1");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await ctx.setOffline(true);
  await page.reload();
  assert.equal(await page.textContent("#ysum"), "Вчера, 22.12: 2, ещё Neo: 1");
  await ctx.close();
});

test("«следующая не раньше»: первые две свободны, потом полтора часа, Neo в счёт, в 22:00 подсказка кончается", async () => {
  const { ctx, page } = await phone({ at: "2027-01-02T10:47:10+03:00" });
  const next = () => page.textContent("#next"), skip = t => page.clock.fastForward(t);
  await smoke(page);
  assert.equal(await next(), "");
  await skip("11:00");
  await smoke(page);
  assert.equal(await next(), "следующая не раньше 12:28");
  await skip("01:29:30");
  assert.equal(await next(), "следующая не раньше 12:28"); // 12:27:40
  await skip("01:00");
  assert.equal(await next(), "промежуток выдержан");
  await page.click("#bar button:nth-child(2)");
  assert.equal(await next(), "следующая не раньше 13:58");
  await skip("08:30:00"); // 20:58
  await smoke(page);
  assert.equal(await next(), "следующая не раньше 22:00");
  await skip("01:03:00");
  assert.equal(await next(), "");
  await ctx.close();
});

test("«следующая не раньше» до дня начала не показывается", async () => {
  const { ctx, page } = await phone({ at: "2027-01-01T19:00:00+03:00" });
  for (let i = 0; i < 3; i++) { await smoke(page); await page.clock.fastForward("20:00"); }
  assert.equal(await page.textContent("#n"), "3");
  assert.equal(await page.textContent("#next"), "");
  await ctx.close();
});

test("«следующая не раньше» молчит утром до 8:00 и не учитывает удалённую", async () => {
  const { ctx, page } = await phone({ at: "2027-01-04T07:05:00+03:00" });
  const next = () => page.textContent("#next");
  await smoke(page);
  await page.clock.fastForward("28:00");
  await smoke(page);
  assert.equal(await next(), "");
  await page.clock.fastForward("34:00"); // 8:07
  await smoke(page);
  assert.equal(await next(), "следующая не раньше 09:37");
  await page.click("#edel"); await page.click("#edel");
  assert.equal(await next(), "следующая не раньше 09:03");
  await ctx.close();
});
