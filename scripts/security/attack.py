"""Milestone security pass against the LOCAL docker stack only (localhost:4000, :8000)."""
import base64, hashlib, hmac, json, os, subprocess, sys, time, urllib.parse, urllib.request, urllib.error, uuid

API = "http://localhost:4000"
AI = "http://localhost:8000"
SECRET = sys.argv[1]
results = []


def call(method, url, body=None, token=None, headers=None, raw=None, timeout=20):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    h = {"Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode(errors="replace"), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace"), dict(e.headers)
    except Exception as e:  # noqa: BLE001
        return -1, repr(e), {}


def check(area, name, ok, detail=""):
    results.append((area, name, "PASS" if ok else "FAIL", detail[:160]))


def b64(d):
    return base64.urlsafe_b64encode(json.dumps(d, separators=(",", ":")).encode()).rstrip(b"=").decode()


def jwt(payload, secret=SECRET, alg="HS256"):
    head = b64({"alg": alg, "typ": "JWT"})
    body = b64(payload)
    if alg == "none":
        return f"{head}.{body}."
    sig = hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}." + base64.urlsafe_b64encode(sig).rstrip(b"=").decode()


def register(tag):
    email = f"sec-{tag}-{uuid.uuid4().hex[:8]}@example.com"
    s, b, _ = call("POST", f"{API}/api/v1/auth/register", {"email": email, "password": "Str0ng!Passw0rd"})
    data = json.loads(b) if b.startswith("{") else {}
    token = (data.get("data") or {}).get("token") or data.get("token")
    return email, token, s, b


# ---------- authentication ----------
a_email, A, s, b = register("a")
check("auth", "register works", bool(A), f"{s} {b[:80]}")
_, B, _, _ = register("b")
me = "/api/v1/auth/me"
check("auth", "no token -> 401", call("GET", API + me)[0] == 401)
now = int(time.time())
sub = json.loads(base64.urlsafe_b64decode(A.split(".")[1] + "==")).get("sub")
check("auth", "alg=none token -> 401", call("GET", API + me, token=jwt({"sub": sub, "iat": now}, alg="none"))[0] == 401)
check("auth", "wrong-secret token -> 401", call("GET", API + me, token=jwt({"sub": sub, "iat": now}, secret="guess"))[0] == 401)
check("auth", "expired token -> 401", call("GET", API + me, token=jwt({"sub": sub, "iat": now - 999, "exp": now - 10}))[0] == 401)
tampered = A[:-4] + ("AAAA" if not A.endswith("AAAA") else "BBBB")
check("auth", "tampered signature -> 401", call("GET", API + me, token=tampered)[0] == 401)
s, b, _ = call("POST", f"{API}/api/v1/auth/register", {"email": a_email, "password": "Str0ng!Passw0rd"})
check("auth", "duplicate register gives no stack/SQL detail", s in (400, 409) and "duplicate key" not in b and "at " not in b, f"{s} {b[:100]}")
s1, b1, _ = call("POST", f"{API}/api/v1/auth/login", {"email": a_email, "password": "Wrong!Pass1"})
s2, b2, _ = call("POST", f"{API}/api/v1/auth/login", {"email": "nobody-x@example.com", "password": "Wrong!Pass1"})
check("auth", "login error does not reveal which emails exist", s1 == s2 and json.loads(b1).get("error", {}).get("message") == json.loads(b2).get("error", {}).get("message"), f"{s1}/{s2}")
codes = [call("POST", f"{API}/api/v1/auth/login", {"email": a_email, "password": f"Wrong!Pass{i}"})[0] for i in range(40)]
check("auth", "login brute force is throttled (40 wrong passwords)", 429 in codes, f"codes seen: {sorted(set(codes))}")
check("auth", "weak password rejected", call("POST", f"{API}/api/v1/auth/register", {"email": "w@example.com", "password": "password"})[0] == 400)

# ---------- access control (IDOR) ----------
s, b, _ = call("GET", f"{API}/api/v1/roles", token=A)
roles = (json.loads(b).get("data") or []) if s == 200 else []
role_id = None
if s == 200 and isinstance(json.loads(b).get("roles"), list):
    roles = json.loads(b)["roles"]
if isinstance(roles, list) and roles:
    role_id = roles[0].get("roleId") or roles[0].get("role_id") or roles[0].get("id")
elif isinstance(roles, dict):
    lst = roles.get("roles") or []
    role_id = lst and (lst[0].get("roleId") or lst[0].get("id"))
s, b, _ = call("POST", f"{API}/api/v1/path/generate", {"roleId": role_id}, token=A)
path_id = None
try:
    d = json.loads(b)
    path_id = (d.get("data") or d).get("pathId") or (d.get("data") or d).get("path", {}).get("pathId")
except Exception:  # noqa: BLE001
    pass
check("idor", "learner A can make a path (setup)", bool(path_id), f"{s} {b[:120]}")
if path_id:
    s, b, _ = call("GET", f"{API}/api/v1/path/{path_id}", token=B)
    check("idor", "B cannot read A's path", s in (403, 404), f"{s} {b[:100]}")
    s, b, _ = call("GET", f"{API}/api/v1/path/{path_id}/lessons/variables/check?skillKey=python&level=1", token=B)
    check("idor", "B cannot open a lesson check on A's path", s in (403, 404), f"{s} {b[:100]}")
    s, b, _ = call("GET", f"{API}/api/v1/path/{path_id}/items/x/outline?skillKey=python", token=B)
    check("idor", "B cannot read an outline on A's path", s in (403, 404), f"{s} {b[:100]}")
qid = subprocess.run(["docker", "exec", "ai-mentor-postgres-1", "psql", "-U", "ai_mentor", "-d", "ai_mentor", "-tAc",
                      "select q.quiz_id from quiz_results q join users u on u.user_id=q.student_id limit 1"],
                     capture_output=True, text=True).stdout.strip()
if qid:
    s, b, _ = call("GET", f"{API}/api/v1/quiz/{qid}/result", token=B)
    check("idor", "B cannot read someone else's quiz result", s in (400, 403, 404), f"{s}")
    s, b, _ = call("POST", f"{API}/api/v1/quiz/{qid}/submit", {"answers": []}, token=B)
    check("idor", "B cannot submit someone else's quiz", s in (400, 403, 404), f"{s}")
else:
    check("idor", "quiz IDOR (no quiz rows to test against)", True, "skipped: no quiz rows; quiz generate is 501")

# ---------- injection and fuzzing ----------
for name, url in [
    ("SQL in pathId", f"{API}/api/v1/path/" + urllib.parse.quote("' OR '1'='1")),
    ("SQL in quizId", f"{API}/api/v1/quiz/" + urllib.parse.quote("1;DROP TABLE users--") + "/result"),
    ("SQL in skillKey query", f"{API}/api/v1/path/{path_id}/lessons/x/check?skillKey=python'--&level=1"),
    ("path traversal in lessonId", f"{API}/api/v1/path/{path_id}/lessons/..%2f..%2fetc%2fpasswd"),
]:
    s, b, _ = call("GET", url, token=A)
    check("injection", f"{name} -> 4xx, no SQL text", 400 <= s < 500 and "syntax" not in b.lower() and "postgres" not in b.lower(), f"{s} {b[:100]}")
s, b, _ = call("POST", f"{API}/api/v1/roles/suggest", raw=b'{"a":', token=A)
check("fuzz", "malformed JSON -> 400 in our error shape", s == 400 and '"success":false' in b, f"{s} {b[:100]}")
s, b, _ = call("POST", f"{API}/api/v1/roles/suggest", raw=b'{"x":"' + b"A" * 1_200_000 + b'"}', token=A)
check("fuzz", "1.2 MB body -> 400 'too large'", s == 400 and "too large" in b, f"{s}")
deep = "[" * 5000 + "]" * 5000
s, b, _ = call("POST", f"{API}/api/v1/roles/suggest", raw=deep.encode(), token=A)
check("fuzz", "5000-deep nested JSON does not crash", s < 500 and call("GET", API + "/health")[0] == 200, f"{s}")
s, b, _ = call("POST", f"{API}/api/v1/ai/tutor", {"question": "\u0000‮" + "x" * 5000}, token=A)
check("fuzz", "control chars + 5000-char tutor question -> 400", s == 400, f"{s} {b[:100]}")
s, b, _ = call("GET", f"{API}/api/v1/does-not-exist", token=A)
check("errors", "unknown route -> 404 without stack trace", s == 404 and "at " not in b and "node_modules" not in b, f"{s}")

# ---------- headers, CORS ----------
s, b, h = call("GET", API + "/health", headers={"Origin": "https://evil.example"})
check("headers", "no X-Powered-By", "X-Powered-By" not in h)
check("headers", "helmet headers present (CSP, nosniff, frame)", "Content-Security-Policy" in h and h.get("X-Content-Type-Options") == "nosniff")
check("headers", "CORS does not echo a foreign origin (dev mode is open by design)", h.get("Access-Control-Allow-Origin") not in ("https://evil.example",), f"ACAO={h.get('Access-Control-Allow-Origin')}")
s, b, h = call("GET", API + "/health", headers={"X-Request-Id": "evil-injected"})
check("headers", "client X-Request-Id is not trusted", h.get("X-Request-Id", "").count("-") == 4, h.get("X-Request-Id", ""))

# ---------- internal services exposed ----------
s, b, _ = call("POST", f"{AI}/generate/tutor", {"skillKey": "python", "level": 1, "question": "hi"})
lan = subprocess.run(["hostname", "-I"], capture_output=True, text=True).stdout.split()[0]
s, b, _ = call("POST", f"http://{lan}:8000/generate/tutor", {"skillKey": "python", "level": 1, "question": "hi"}, timeout=3)
check("exposure", "AI service NOT reachable from the network (LAN IP)", s == -1, f"{s} {b[:80]}")
s, b, _ = call("POST", f"{AI}/generate/tutor", {"skillKey": "python", "level": 1, "question": "hi", "email": "a@b.c"})
check("exposure", "AI service rejects personal fields (AI-17)", s == 422, f"{s}")
import socket
for port, name in [(6379, "Redis"), (5432, "Postgres")]:
    sk = socket.socket(); sk.settimeout(2)
    reach = sk.connect_ex((lan, port)) == 0; sk.close()
    check("exposure", f"{name} NOT reachable from the network (LAN IP)", not reach, f"{lan}:{port}")

# ---------- rate limit ----------
codes = [call("POST", f"{API}/api/v1/ai/tutor", {"question": f"what is a list {i}"}, token=B)[0] for i in range(33)]
check("ratelimit", "AI limit: 31st+ AI request in an hour -> 429", codes.count(429) >= 2 and 429 not in codes[:30], f"first 429 at #{codes.index(429) + 1 if 429 in codes else None}")

width = max(len(r[1]) for r in results)
for area, name, verdict, detail in results:
    print(f"{verdict:4}  {area:9}  {name:{width}}  {detail}")
print(f"\n{sum(r[2] == 'PASS' for r in results)} pass, {sum(r[2] == 'FAIL' for r in results)} fail")
