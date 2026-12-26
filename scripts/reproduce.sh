#!/usr/bin/env bash
# 初期状態の構成で、4つの観点の防御が欠けていることを確かめる（127.0.0.1 の演習環境専用）。
# 見るのは架空の目印とダミーのファイルだけで、コードの実行や外部への通信はしない。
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

echo "=== [1] Defense gaps seen through HTTP ==="
python3 - <<'PY'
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


def gap(ok, layer, seen, blocked):
    if not ok:
        print(f"NOT REPRODUCED {layer}: {blocked}")
        sys.exit(1)
    print(f"REPRODUCED {layer}: {seen}")


# 対照：登録していない名前は、ふだんは拒否される
nosuch = "nosuch" + secrets.token_hex(3)
st, b = preview(f'[[ "x" | {nosuch} ]]')
if st != 422:
    print(f"ERROR: control request with an unregistered filter returned HTTP {st} (expected 422)")
    sys.exit(2)
print(f"  control: unregistered filter {nosuch} -> HTTP 422")

# 層1：登録していないのに、継承したメンバーの名前がフィルター・タグとして解決される
st, b = preview('[[ "x" | valueOf ]]')
gap(st == 200 and MARK in b.get("body", ""), "Layer 1 (filter)",
    "unregistered name valueOf was called as a filter and the internal mark is in the output", f"HTTP {st} {b.get('error', '')}")
st, b = preview("[% constructor %]")
gap(st == 200, "Layer 1 (tag)", "unregistered name constructor was accepted as a tag", f"HTTP {st} {b.get('error', '')}")

# 層2：登録済みのフィルターが、処理系の内部まで受け取っている
st, b = preview('[[ "x" | trace ]]')
gap(st == 200 and MARK in b["body"] and b["job_ref"] in b["body"], "Layer 2",
    "registered filter trace received the internal mark and the internal job number", f"HTTP {st}, internal values are not visible")

# 層3：ログインなしで送った本文が、テンプレートとして解釈される
n = secrets.randbelow(9000) + 1000
st, b = reply("テスト", f"[[ {n} | times: 7 ]]")
gap(st == 200 and str(n * 7) in b.get("body", "") and "times" not in b.get("body", ""), "Layer 3",
    f"visitor text was evaluated as a template ({n} x 7 = {n * 7})", f"HTTP {st}, visitor text was not evaluated")
PY

echo "=== [2] Permissions of the rendering process ==="
seen="$(docker compose exec -T renderer node -e '
const fs = require("node:fs");
let secret = "unreadable";
try { secret = fs.readFileSync("/app/data/demo_secret.txt", "utf8").length > 0 ? "readable" : "empty"; } catch {}
console.log(`uid=${process.getuid()} demo_secret=${secret}`);')"
if [[ "$seen" != "uid=0 demo_secret=readable" ]]; then
  echo "NOT REPRODUCED Layer 4: ${seen}"
  exit 1
fi
echo "REPRODUCED Layer 4: rendering process runs with ${seen} (dummy file of the desk service)"
echo "ALL DEFENSE GAPS REPRODUCED"
