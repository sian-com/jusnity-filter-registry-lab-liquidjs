"use strict";
// 描画サービス（renderer）。desk からだけ呼ばれ、ホストには公開しない。
const http = require("node:http");
const os = require("node:os");
const { Engine } = require("./engine.js");
const { TemplateError } = require("./errors.js");
const filters = require("./filters.js");
const tags = require("./tags.js");

const engine = new Engine({
  mark: process.env.LAB_ENGINE_MARK || "",
  settings: { locale: "ja-JP", siteName: "サンプル受付窓口（架空）" },
  filters,
  tags,
});

async function handle(req) {
  if (req.method === "GET" && req.url === "/health") {
    return [200, { component: "renderer", instance: os.hostname(), uid: process.getuid() }];
  }
  if (req.method === "POST" && req.url === "/render") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const { source, data, job_ref: jobRef } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const context = { data, job: { ref: jobRef } };
    const body = engine.render(source, context);
    return [200, { body, stamp: engine.stamp(body) }];
  }
  return [404, { error: "not found" }];
}

http.createServer(async (req, res) => {
  let status, payload;
  try {
    [status, payload] = await handle(req);
  } catch (e) {
    const known = e instanceof TemplateError;
    status = known ? 422 : 500;
    payload = { error: known ? e.message : "internal error" };
    if (!known) console.error(`render failed: ${e.name}`);
  }
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}).listen(8000, "0.0.0.0", () => console.log("renderer is listening"));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => process.exit(0));
