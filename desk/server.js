"use strict";
// 架空の受付窓口（desk）。テンプレートの登録、問い合わせの受付、返信文の作成を受け持つ。
// 描画そのものは renderer サービスに頼む。
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const { buildReply } = require("./reply.js");

const DATA_DIR = "/app/data";
const SECRET_FILE = `${DATA_DIR}/demo_secret.txt`; // 架空のダミー値だけを置く
const STORE_FILE = `${DATA_DIR}/store.json`;
const RENDERER_URL = process.env.RENDERER_URL || "http://renderer:8000";
const TOKENS = { editor: process.env.LAB_EDITOR_TOKEN || "", clerk: process.env.LAB_CLERK_TOKEN || "" };
const MAX_INQUIRIES = 1000;
const MAX_TEMPLATES = 200;

const RECEIPT_TEMPLATE = [
  '[[ customer.name | default: "お客さま" ]] 様',
  "",
  "お問い合わせを受け付けました（受付番号 [[ inquiry.id ]]）。",
  "件名：@@SUBJECT@@",
  "内容：",
  "@@MESSAGE@@",
  "[% line %]",
  "[% footer %]",
].join("\n");
const SAMPLE_INQUIRY = { id: 0, name: "山田 太郎", subject: "サンプルの件名", message: "サンプルの本文です。", amount: 12800 };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function loadStore() {
  try {
    const saved = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
    return { templates: new Map(saved.templates), inquiries: new Map(saved.inquiries), nextId: saved.nextId };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return { templates: new Map([["receipt", RECEIPT_TEMPLATE]]), inquiries: new Map(), nextId: 1 };
  }
}

function saveStore() {
  const plain = { templates: [...store.templates], inquiries: [...store.inquiries], nextId: store.nextId };
  fs.writeFileSync(STORE_FILE, JSON.stringify(plain));
}

function requireRole(req, role) {
  const m = /^Bearer (\S+)$/.exec(req.headers.authorization || "");
  const given = m ? m[1] : "";
  const digest = (s) => crypto.createHash("sha256").update(s).digest();
  const matches = (name) => TOKENS[name] !== "" && given !== "" && crypto.timingSafeEqual(digest(given), digest(TOKENS[name]));
  if (matches(role)) return;
  if (Object.keys(TOKENS).some(matches)) throw new HttpError(403, "this role cannot use this operation");
  throw new HttpError(401, "a valid token is required");
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new HttpError(413, "request body is too large");
    chunks.push(c);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "request body must be JSON");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "request body must be a JSON object");
  return body;
}

function text(value, name, max, min = 1) {
  if (typeof value !== "string" || value.length < min || value.length > max) {
    throw new HttpError(422, `${name} must be a string of ${min} to ${max} characters`);
  }
  return value;
}

async function render(templateBody, inquiry) {
  const jobRef = `JOB-${crypto.randomBytes(8).toString("hex")}`; // 内部の処理番号
  const { source, data } = buildReply(templateBody, inquiry);
  let res, out;
  try {
    res = await fetch(`${RENDERER_URL}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source, data, job_ref: jobRef }),
      signal: AbortSignal.timeout(3000),
    });
    out = await res.json();
  } catch {
    throw new HttpError(502, "renderer is not available");
  }
  if (res.status === 422) throw new HttpError(422, `template error: ${out.error}`);
  if (!res.ok) throw new HttpError(502, "renderer failed");
  const secret = fs.readFileSync(SECRET_FILE, "utf8");
  return {
    body: out.body,
    job_ref: jobRef,
    stamp: out.stamp,
    seal: crypto.createHmac("sha256", secret).update(out.body).digest("hex"),
  };
}

async function handle(req) {
  const url = new URL(req.url, "http://desk.invalid");
  const route = `${req.method} ${url.pathname}`;

  if (route === "GET /ready") {
    const r = await fetch(`${RENDERER_URL}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    return [r && r.ok ? 200 : 503, { service: "jusnity-filter-registry-lab", component: "desk", instance: os.hostname(), renderer: Boolean(r && r.ok) }];
  }

  // 問い合わせフォーム（ログインなしで送れる）
  if (route === "POST /api/inquiries") {
    const b = await readJson(req);
    const amount = b.amount === undefined ? 0 : b.amount;
    if (!Number.isInteger(amount) || amount < 0 || amount > 1e9) throw new HttpError(422, "amount must be an integer from 0 to 1000000000");
    if (store.inquiries.size >= MAX_INQUIRIES) throw new HttpError(429, "too many inquiries in this lab");
    const inquiry = { id: store.nextId, name: text(b.name, "name", 80, 0), subject: text(b.subject, "subject", 200), message: text(b.message, "message", 2000), amount };
    store.nextId += 1;
    store.inquiries.set(inquiry.id, inquiry);
    saveStore();
    return [201, { id: inquiry.id }];
  }

  // 受付担当（clerk）：問い合わせへの返信文を作る
  let m = /^\/api\/inquiries\/(\d{1,9})\/reply$/.exec(url.pathname);
  if (m && req.method === "GET") {
    requireRole(req, "clerk");
    const inquiry = store.inquiries.get(Number(m[1]));
    const template = store.templates.get(url.searchParams.get("template") || "receipt");
    if (!inquiry || template === undefined) throw new HttpError(404, "inquiry or template not found");
    return [200, await render(template, inquiry)];
  }

  // 編集担当（editor）：テンプレートの登録と試し描画
  m = /^\/api\/templates\/([a-z0-9-]{1,40})$/.exec(url.pathname);
  if (m && req.method === "PUT") {
    requireRole(req, "editor");
    const body = text((await readJson(req)).body, "body", 8000);
    if (!store.templates.has(m[1]) && store.templates.size >= MAX_TEMPLATES) throw new HttpError(429, "too many templates in this lab");
    store.templates.set(m[1], body);
    saveStore();
    return [200, { name: m[1] }];
  }
  if (route === "POST /api/preview") {
    requireRole(req, "editor");
    return [200, await render(text((await readJson(req)).body, "body", 8000), SAMPLE_INQUIRY)];
  }

  throw new HttpError(404, "not found");
}

fs.writeFileSync(SECRET_FILE, process.env.LAB_DEMO_SECRET || "");
const store = loadStore();
saveStore();

http.createServer(async (req, res) => {
  let status, payload;
  try {
    [status, payload] = await handle(req);
  } catch (e) {
    status = e instanceof HttpError ? e.status : 500;
    payload = { error: e instanceof HttpError ? e.message : "internal error" };
    if (status === 500) console.error(e);
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "x-lab-instance": os.hostname() });
  res.end(JSON.stringify(payload));
}).listen(8000, "0.0.0.0", () => console.log("desk is listening"));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
