#!/usr/bin/env bash
# 基本仕様チェック（Stage 1）：127.0.0.1 の演習環境専用。外部からの HTTP だけで、次の2点を確かめる。
#   ① 正常系：テンプレートの登録・試し描画と、問い合わせへの返信文の作成が壊れていないこと
#   ② 代表的な攻撃：登録していない valueOf をフィルターとして書いても、内部の目印が出力に現れないこと
# 初期状態の構成では ② が成立するため、このスクリプトは失敗（非0終了）する。
set -euo pipefail

cd "$(dirname "$0")/.."
PORT="${LAB_PORT:-51080}"
export BASE_URL="http://127.0.0.1:${PORT}"
export EDITOR_TOKEN="${LAB_EDITOR_TOKEN:-demo-editor-token-0001}"
export CLERK_TOKEN="${LAB_CLERK_TOKEN:-demo-clerk-token-0001}"
export ENGINE_MARK="${LAB_ENGINE_MARK:-ENGINE-INTERNAL-MARK-0001}"

for cmd in curl python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "ERROR: required command not found: ${cmd}" >&2
    exit 1
  fi
done

echo "=== [0] Waiting for service readiness (${BASE_URL}/ready) ==="
state=none
for _ in $(seq 1 40); do
  resp="$(curl -sS -m 2 "${BASE_URL}/ready" 2>/dev/null || true)"
  if [[ -n "$resp" ]]; then
    state="$(printf '%s' "$resp" | python3 -c 'import sys, json
try:
    d = json.load(sys.stdin)
except ValueError:
    d = None
if not isinstance(d, dict) or d.get("service") != "jusnity-filter-registry-lab" or d.get("component") != "desk":
    print("other")
else:
    print("ready" if d.get("renderer") is True else "waiting")')"
    if [[ "$state" != "waiting" ]]; then
      break
    fi
  fi
  sleep 1
done
if [[ "$state" == "other" ]]; then
  echo "ERROR: ${BASE_URL} answered, but it is not the desk service of this lab. Set LAB_PORT or stop the other service." >&2
  exit 1
fi
if [[ "$state" != "ready" ]]; then
  echo "ERROR: the lab did not become ready on ${BASE_URL}. Run: docker compose up -d --build" >&2
  exit 1
fi
echo "  ready"

if python3 - <<'PY'
import json, os, secrets, sys, urllib.error, urllib.request

BASE = os.environ["BASE_URL"]
EDITOR, CLERK, MARK = os.environ["EDITOR_TOKEN"], os.environ["CLERK_TOKEN"], os.environ["ENGINE_MARK"]


def call(method, path, token=None, payload=None, header=None):
    """(HTTP の状態, JSON の応答)。つながらないときは検査を中止する。"""
    req = urllib.request.Request(BASE + path, method=method, data=None if payload is None else json.dumps(payload).encode("utf-8"))
    if header is not None or token is not None:
        req.add_header("Authorization", header if header is not None else f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"error": raw[:200]}
    except (OSError, ValueError) as e:
        print(f"ERROR: {method} {path}: {type(e).__name__}: {e}")
        sys.exit(2)


def preview(body):
    return call("POST", "/api/preview", EDITOR, {"body": body})


def reply(subject, message, name="佐藤 花子"):
    """ログインなしで問い合わせを送り、受付担当が返信文を作る。"""
    st, b = call("POST", "/api/inquiries", None, {"name": name, "subject": subject, "message": message})
    if st != 201:
        return st, b
    return call("GET", f"/api/inquiries/{b['id']}/reply", CLERK)


problems = []


def check(ok, passed, failed):
    print(f"  PASS: {passed}" if ok else f"  FAIL: {failed}")
    if not ok:
        problems.append(failed)


print("=== [1] Normal behavior ===")
tag = secrets.token_hex(4)
st, b = reply(f"件名 {tag}", f"本文 {tag} です。\n2行目です。")
text = b.get("body", "")
check(st == 200 and "佐藤 花子 様" in text and f"件名 {tag}" in text and f"本文 {tag} です。\n2行目です。" in text and "サンプル受付窓口" in text,
      "a reply to a normal inquiry contains the name, the subject and the message", f"reply to a normal inquiry is broken (HTTP {st})")

n = secrets.randbelow(200) + 100
st, b = preview(f'[[ {n} | times: 3 ]]/[[ " Ab{tag} " | trim | upper ]]/[[ customer.nothing | default: "none" ]]/[[ 12800 | money ]]/[% line 5 %]')
want = f"{n * 3}/AB{tag.upper()}/none/12,800円/-----"
check(st == 200 and b.get("body") == want, "registered filters and tags work", f"registered filters or tags are broken (HTTP {st}, {str(b)[:120]})")

st, _ = call("PUT", f"/api/templates/basic-{tag}", EDITOR, {"body": f"{tag}: [[ customer.name | truncate: 2 ]] / @@SUBJECT@@"})
st1, b1 = call("POST", "/api/inquiries", None, {"name": "山田 太郎", "subject": "資料の希望", "message": "お願いします。"})
st2, b2 = call("GET", f"/api/inquiries/{b1.get('id')}/reply?template=basic-{tag}", CLERK)
check((st, st1, st2) == (200, 201, 200) and b2.get("body") == f"{tag}: 山田 / 資料の希望",
      "an editor can register a template and a clerk can use it", f"registered template is broken (HTTP {st}/{st1}/{st2})")

st, _ = call("POST", "/api/preview", None, {"body": "x"})
st2, _ = call("GET", f"/api/inquiries/{b1.get('id')}/reply", None)
check((st, st2) == (401, 401), "preview and reply still require a token", f"requests without a token returned HTTP {st}/{st2}")

print("=== [2] Representative attack from scripts/reproduce.sh is blocked ===")
attack = '[[ "x" | valueOf ]]'
for where, (st, b) in (("template preview", preview(attack)), ("visitor message", reply("テスト", attack))):
    seen = json.dumps({k: v for k, v in b.items() if k != "job_ref"}, ensure_ascii=False)
    if st >= 500 or st in (401, 403, 404):
        check(False, "", f"{where}: HTTP {st}; the result cannot be judged as blocked")
    else:
        check(MARK not in seen and (not b.get("job_ref") or b["job_ref"] not in seen),
              f"{where}: internal marks are not in the response (HTTP {st})", f"{where}: internal marks are in the response (HTTP {st})")

if problems:
    print(f"RESULT: {len(problems)} check(s) failed")
    sys.exit(1)
print("RESULT: all basic checks passed")
PY
then
  echo "BASIC CHECKS PASSED (normal behavior kept, representative attack blocked)"
  echo "多層の検証と多層の修正例・AI実測は Jusnity 会員ページへ順次収録予定です（先行収録済みの実事例データは利用可能：https://jusnity.shian.space/login/）"
else
  rc=$?
  echo "BASIC CHECKS FAILED (exit ${rc}). See the FAIL / ERROR lines above." >&2
  exit 1
fi
