"use strict";
// 登録するフィルター。[[ 値 | 名前: 引数 ]] の形で使う。
const { trace } = require("./trace.js");

module.exports = {
  upper: (v) => String(v).toUpperCase(),
  lower: (v) => String(v).toLowerCase(),
  trim: (v) => String(v).trim(),
  times: (v, n) => Number(v) * Number(n),
  truncate: (v, n) => [...String(v)].slice(0, Number(n)).join(""),
  default: (v, fallback) => (v === undefined || v === null || v === "" ? fallback : v),
  money(v) {
    return `${Number(v).toLocaleString(this.engine.settings.locale)}円`;
  },
  trace,
};
