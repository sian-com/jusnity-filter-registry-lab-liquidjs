"use strict";
// 調査用の部品。フィルター・タグとして呼ばれたときに受け取ったものを、そのまま一覧にして返す。
// テンプレートの作者が呼び出し方を確かめるために使う（フィルター trace とタグ trace の両方に登録してある）。

function describe(value, depth, seen) {
  if (typeof value === "function") return `[function ${value.name}]`;
  if (value === null || typeof value !== "object") return value === undefined ? null : value;
  if (seen.has(value)) return "[seen]";
  if (depth === 0) return "[deep]";
  seen.add(value);
  if (value instanceof Map) return [...value].map((pair) => describe(pair, depth - 1, seen));
  if (value instanceof Set || Array.isArray(value)) return [...value].map((v) => describe(v, depth - 1, seen));
  const out = Object.create(null);
  for (let o = value; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Reflect.ownKeys(o)) {
      if (String(key) in out) continue;
      try {
        out[String(key)] = describe(value[key], depth - 1, seen);
      } catch {
        out[String(key)] = "[error]";
      }
    }
  }
  return out;
}

function trace(value, ...args) {
  return JSON.stringify({ value: describe(value, 6, new Set()), args: describe(args, 6, new Set()), call: describe(this, 6, new Set()) });
}

module.exports = { trace };
