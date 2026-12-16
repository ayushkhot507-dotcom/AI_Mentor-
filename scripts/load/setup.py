"""Make N learners with a path each on the LOCAL stack, and write tokens for k6."""
import base64, hashlib, hmac, json, subprocess, sys, time, urllib.request
from concurrent.futures import ThreadPoolExecutor

N = int(sys.argv[2]) if len(sys.argv) > 2 else 1000
SECRET = sys.argv[1]
API = "http://localhost:4000/api/v1"


def b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def token(sub: str) -> str:
    head = b64(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    body = b64(json.dumps({"sub": sub, "role": "learner", "iat": int(time.time()), "exp": int(time.time()) + 86400}).encode())
    sig = hmac.new(SECRET.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}.{b64(sig)}"


sql = (f"INSERT INTO users (email, login_provider) SELECT 'load'||g||'-'||extract(epoch from now())::bigint||'@example.com', 'email' "
       f"FROM generate_series(1,{N}) g RETURNING user_id")
ids = subprocess.run(["docker", "exec", "ai-mentor-postgres-1", "psql", "-U", "ai_mentor", "-d", "ai_mentor", "-tAc", sql],
                     capture_output=True, text=True, check=True).stdout.split()
ids = [i for i in ids if len(i) == 36]
role = subprocess.run(["docker", "exec", "ai-mentor-postgres-1", "psql", "-U", "ai_mentor", "-d", "ai_mentor", "-tAc",
                       "select role_id from roles order by role_name limit 1"], capture_output=True, text=True).stdout.strip()


def make(uid):
    t = token(uid)
    req = urllib.request.Request(f"{API}/path/generate", data=json.dumps({"roleId": role}).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Authorization": f"Bearer {t}"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return {"token": t, "pathId": json.load(r)["pathId"]}


with ThreadPoolExecutor(16) as pool:
    users = list(pool.map(make, ids))
json.dump(users, open(sys.argv[3] if len(sys.argv) > 3 else "users.json", "w"))
print(f"{len(users)} learners with paths, role {role}")
