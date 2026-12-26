"use strict";
// テンプレートの書き方が原因の失敗。利用者へ 422 で返す。
class TemplateError extends Error {}
module.exports = { TemplateError };
