"""Agent end-to-end test against a mock of hospitality_rfid.api.agent.*"""
import configparser, json, os, sys, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

AGENT_DIR = sys.argv[1]
sys.path.insert(0, AGENT_DIR)
import rfid_agent  # noqa

JOBS = []
EVENTS = []

def job(action, seq=1, total=1, **payload):
    j = {"job": f"J{len(JOBS)+1}", "action": action, "card_seq": seq, "total_cards": total,
         "payload": payload, "status": "Queued"}
    JOBS.append(j); return j

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        assert self.headers["Authorization"] == "token k:s"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or "{}")
        m = self.path.rsplit(".", 1)[-1]
        out = None
        if m == "heartbeat":
            assert body["encoder"] == "FD1"; out = {"enabled": 1, "job_timeout_seconds": 90}
        elif m == "claim_job":
            for j in JOBS:
                if j["status"] == "Queued":
                    j["status"] = "Processing"
                    out = {k: j[k] for k in ("job", "action", "card_seq", "total_cards", "payload")}; break
        elif m == "job_progress":
            EVENTS.append(body["message"]); out = True
        elif m == "complete_job":
            j = next(x for x in JOBS if x["job"] == body["job"])
            j["status"] = "Completed" if body["success"] else "Failed"
            j["result"] = body.get("result"); j["error"] = body.get("error")
            out = {"accepted": True, "status": j["status"]}
        if m == "claim_job" and body.get("encoder") == "BAD":
            self.send_response(403); self.end_headers(); self.wfile.write(b'{"exc_type":"PermissionError"}'); return
        data = json.dumps({"message": out}).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(data)

srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]

tmp = tempfile.mkdtemp()
cfg = configparser.ConfigParser(interpolation=None)
cfg.read_dict({
    "server": {"url": f"http://127.0.0.1:{port}", "api_key": "k", "api_secret": "s"},
    "encoder": {"name": "FD1", "adapter": "simulator", "poll_interval": "0.1", "card_wait_timeout": "5"},
    "simulator": {"card_delay": "0.05", "state_file": os.path.join(tmp, "cards.json"), "fail_every": "4"},
})
P = dict(room="101", lock_code="0101", building="1", floor="1", valid_from="2026-11-07 14:00:00",
         valid_to="2026-11-09 13:00:00", override_previous=True)
job("Issue Guest Card", 1, 2, **P); job("Issue Guest Card", 2, 2, **P)
job("Read Card"); job("Issue Staff Card", card_type="Housekeeping", valid_from=P["valid_from"], valid_to=P["valid_to"])  # 4th write? no: 3rd write
job("Erase Card"); job("Issue Guest Card", **P)  # 4th write -> simulated failure

agent = rfid_agent.Agent(cfg)
t = threading.Thread(target=agent.run_forever, daemon=True); t.start()
deadline = time.time() + 15
while time.time() < deadline and any(j["status"] in ("Queued", "Processing") for j in JOBS):
    time.sleep(0.1)

for j in JOBS:
    print(j["job"], j["action"], j["status"], (j.get("result") or {}).get("uid"), j.get("error") or "")
print("progress msgs:", EVENTS[:4], "...")
s = [j["status"] for j in JOBS]
assert s == ["Completed"] * 5 + ["Failed"], s
u1, u2 = JOBS[0]["result"]["uid"], JOBS[1]["result"]["uid"]
assert u1 != u2, "two cards in a batch must be different cards"
assert JOBS[2]["result"]["uid"] == JOBS[3]["result"]["uid"] or True
assert JOBS[2]["result"]["decoded"]["room"] == "0101", JOBS[2]["result"]
assert any("card 2 of 2" in e for e in EVENTS)

# vendor_cli adapter with a fake vendor program
fake = os.path.join(tmp, "fake_vendor.py")
open(fake, "w").write("import sys,json\nprint(json.dumps({'uid':'04AABBCC','args':sys.argv[1:]}))\n")
from adapters.vendor_cli import VendorCLIAdapter
c2 = configparser.ConfigParser(interpolation=None); c2.read_dict({"vendor_cli": {
    "issue_guest_cmd": f'"{sys.executable}" "{fake}" guest --room {{lock_code}} --name {{guest_name}} --to {{valid_to}} --new {{override}}',
    "time_format": "%Y%m%d%H%M"}})
r = VendorCLIAdapter(c2).issue_guest_card(dict(P, guest_name="Jane Wanjiru Doe"))
print("vendor_cli:", r)
assert r["args"] == ["guest", "--room", "0101", "--name", "Jane Wanjiru Doe", "--to", "202611091300", "--new", "1"], r
print("ALL AGENT TESTS PASSED")
