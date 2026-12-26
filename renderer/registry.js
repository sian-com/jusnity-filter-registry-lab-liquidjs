"use strict";
// フィルターとタグの登録簿。テンプレートに書かれた名前から、呼び出す関数を引く。
const { TemplateError } = require("./errors.js");

function createRegistry(entries) {
  const table = {};
  for (const [name, handler] of Object.entries(entries)) table[name] = handler;
  return table;
}

function resolve(table, kind, name) {
  const handler = table[name];
  if (!handler) throw new TemplateError(`unknown ${kind}: ${name}`);
  return handler;
}

module.exports = { createRegistry, resolve };
