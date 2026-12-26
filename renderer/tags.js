"use strict";
// 登録するタグ。[% 名前 引数 %] の形で使う。
const { trace } = require("./trace.js");

module.exports = {
  line: (width) => "-".repeat(Math.min(Math.max(Number(width) || 20, 1), 80)),
  footer() {
    return this.engine.settings.siteName;
  },
  trace,
};
