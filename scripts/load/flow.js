// k6 learner-flow test against the LOCAL stack only. SCENARIO = load | stress | spike | soak
import http from "k6/http";
import { check, sleep } from "k6";
import { SharedArray } from "k6/data";

const users = new SharedArray("users", () => JSON.parse(open("/load/users.json")));
const API = "http://localhost:4000/api/v1";

// 429 is the AI limit doing its job (NFR-05 excludes it from the error budget).
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 399 }, 429));

const profiles = {
  load: { executor: "ramping-vus", startVUs: 0, stages: [{ duration: "30s", target: 200 }, { duration: "2m", target: 200 }, { duration: "15s", target: 0 }] },
  stress: { executor: "ramping-vus", startVUs: 0, stages: [
    { duration: "30s", target: 500 }, { duration: "1m", target: 500 },
    { duration: "30s", target: 1000 }, { duration: "1m", target: 1000 },
    { duration: "30s", target: 2000 }, { duration: "1m", target: 2000 }, { duration: "20s", target: 0 }] },
  spike: { executor: "ramping-vus", startVUs: 0, stages: [{ duration: "10s", target: 1500 }, { duration: "40s", target: 1500 }, { duration: "10s", target: 0 }] },
  soak: { executor: "constant-vus", vus: 200, duration: __ENV.SOAK || "10m" },
};

export const options = {
  scenarios: { flow: profiles[__ENV.SCENARIO || "load"] },
  thresholds: {
    http_req_failed: ["rate<0.01"],          // NFR-05: under 1% errors, 429 excluded
    http_req_duration: ["p(95)<3000"],       // nothing waits more than 3 s at p95
  },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

export default function () {
  const u = users[(__VU - 1) % users.length];
  const h = { headers: { Authorization: `Bearer ${u.token}`, "Content-Type": "application/json" }, timeout: "20s" };
  const r = [
    http.get(`${API}/learning/dashboard`, Object.assign({ tags: { name: "dashboard" } }, h)),
    http.get(`${API}/path/${u.pathId}`, Object.assign({ tags: { name: "path" } }, h)),
    http.get(`${API}/path/${u.pathId}/items/1/outline?skillKey=python&level=1`, Object.assign({ tags: { name: "outline(cached)" } }, h)),
    http.get(`${API}/path/${u.pathId}/lessons/variables?skillKey=python&level=1&topic=Variables`, Object.assign({ tags: { name: "lesson(cached)" } }, h)),
    http.post(`${API}/roles/suggest`, JSON.stringify({}), Object.assign({ tags: { name: "roles/suggest" } }, h)),
  ];
  check(r, { "no 5xx": (rs) => rs.every((x) => x.status < 500 && x.status !== 0) });
  sleep(1); // think time: one learner action per second
}
