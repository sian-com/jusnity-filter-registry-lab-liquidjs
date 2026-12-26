"use strict";
// 教材用に自作した、小さなテンプレート処理系。
//   [[ 値 | フィルター: 引数, 引数 | フィルター ]]  … 値の出力
//   [% タグ 引数 %]                                … 定型の部品
// 値と引数に書けるのは、"文字列"・数・データの参照（customer.name など）だけ。
const crypto = require("node:crypto");
const { TemplateError } = require("./errors.js");
const { createRegistry, resolve } = require("./registry.js");

const TOKEN = /\s*(?:"([^"]*)"|'([^']*)'|(-?\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*(?:\.[\w$]+)*)|([|:,]))\s*/y;

function tokenize(text) {
  const tokens = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new TemplateError(`syntax error near position ${at}`);
    if (m[1] !== undefined || m[2] !== undefined) tokens.push({ type: "value", value: m[1] ?? m[2] });
    else if (m[3] !== undefined) tokens.push({ type: "value", value: Number(m[3]) });
    else if (m[4] !== undefined) tokens.push({ type: "path", value: m[4] });
    else tokens.push({ type: m[5] });
  }
  return tokens;
}

function lookup(data, path) {
  let current = data;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

function toText(value) {
  if (value === undefined || value === null) return "";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

class Engine {
  constructor({ mark, settings, filters, tags }) {
    this.mark = mark; // 処理系の内部の目印（架空の値）
    this.settings = settings;
    this.filters = createRegistry(filters);
    this.tags = createRegistry(tags);
  }

  callInfo(context) {
    return { context, engine: this };
  }

  operand(token, context) {
    if (token && token.type === "value") return token.value;
    if (token && token.type === "path") return lookup(context.data, token.value);
    throw new TemplateError("syntax error: a value is expected");
  }

  output(text, context) {
    const tokens = tokenize(text);
    let value = this.operand(tokens.shift(), context);
    while (tokens.length) {
      const pipe = tokens.shift();
      const name = tokens.shift();
      if (pipe.type !== "|" || !name || name.type !== "path") throw new TemplateError("syntax error: a filter is expected");
      const args = [];
      if (tokens.length && tokens[0].type === ":") {
        do {
          tokens.shift();
          args.push(this.operand(tokens.shift(), context));
        } while (tokens.length && tokens[0].type === ",");
      }
      const handler = resolve(this.filters, "filter", name.value);
      value = handler.apply(this.callInfo(context), [value, ...args]);
    }
    return toText(value);
  }

  tag(text, context) {
    const [name, ...args] = tokenize(text);
    if (!name || name.type !== "path" || args.length > 1) throw new TemplateError("syntax error: a tag is expected");
    const handler = resolve(this.tags, "tag", name.value);
    return toText(handler.apply(this.callInfo(context), args.map((a) => this.operand(a, context))));
  }

  render(source, context) {
    let out = "";
    let pos = 0;
    while (pos < source.length) {
      const rest = source.slice(pos);
      const start = rest.search(/\[\[|\[%/);
      if (start < 0) return out + rest;
      const isOutput = rest.startsWith("[[", start);
      const end = rest.indexOf(isOutput ? "]]" : "%]", start + 2);
      if (end < 0) throw new TemplateError("syntax error: the closing mark is missing");
      const inner = rest.slice(start + 2, end);
      out += rest.slice(0, start) + (isOutput ? this.output(inner, context) : this.tag(inner, context));
      pos += end + 2;
    }
    return out;
  }

  // 出力が、この処理系で作られたことを示す印
  stamp(body) {
    return crypto.createHmac("sha256", this.mark).update(body).digest("hex");
  }
}

module.exports = { Engine };
