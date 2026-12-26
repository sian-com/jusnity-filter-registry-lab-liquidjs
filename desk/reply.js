"use strict";
// 返信文の組み立て。テンプレートの差し込み位置（@@SUBJECT@@・@@MESSAGE@@）に、問い合わせの件名と本文を入れる。

function buildReply(templateBody, inquiry) {
  const source = templateBody
    .replaceAll("@@SUBJECT@@", () => inquiry.subject)
    .replaceAll("@@MESSAGE@@", () => inquiry.message);
  const data = {
    customer: { name: inquiry.name },
    inquiry: { id: inquiry.id, amount: inquiry.amount },
  };
  return { source, data };
}

module.exports = { buildReply };
