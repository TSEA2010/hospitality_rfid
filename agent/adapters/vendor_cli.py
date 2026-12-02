"""Drive the lock vendor's encoder through a command-line program.

Use this when the vendor ships an encoder .exe / interface tool, or when you
wrap the vendor DLL in a tiny program of your own (often easiest for 32-bit
DLLs, or SDKs that ship as C#/.NET samples).

Each command is a template. Placeholders are filled from the job payload:
    {lock_code} {building} {floor} {room} {lock_id} {guest_name} {card_seq}
    {valid_from} {valid_to}  formatted with time_format (default %Y%m%d%H%M)
    {override}               1 / 0
    {card_type} {holder_name}
The template is split into arguments BEFORE filling, so values with spaces are safe.

The program must exit 0 on success and print either a JSON object
    {"uid": "04A1B2C3", "vendor_card_no": "17"}
or key=value lines
    uid=04A1B2C3
Non-zero exit = failure; stderr/stdout is shown to the clerk.
"""

import json
import shlex
import subprocess
import time

from . import AdapterError, BaseAdapter, parse_dt


class VendorCLIAdapter(BaseAdapter):
	name = "vendor_cli"

	def __init__(self, cfg):
		super().__init__(cfg)
		if not cfg.has_section("vendor_cli"):
			raise SystemExit("[vendor_cli] section missing in config.ini")
		self.sec = cfg["vendor_cli"]
		self.time_format = self.sec.get("time_format", "%Y%m%d%H%M", raw=True)
		self.timeout = self.sec.getfloat("command_timeout", fallback=30)
		self.current = None

	def describe(self):
		return f"vendor_cli ({(self.sec.get('issue_guest_cmd', '', raw=True) or '?').split(' ')[0]})"

	def _run(self, key, payload=None, required=True):
		tpl = self.sec.get(key, raw=True)
		if not tpl:
			if required:
				raise AdapterError(f"{key} is not configured in [vendor_cli]")
			return None
		p = dict(payload or {})
		for k in ("valid_from", "valid_to"):
			if p.get(k):
				p[k] = parse_dt(p[k]).strftime(self.time_format)
		p["override"] = 1 if p.get("override_previous") else 0
		values = _Default(p)
		args = [a.format_map(values) for a in shlex.split(tpl, posix=True)]
		try:
			cp = subprocess.run(args, capture_output=True, text=True, timeout=self.timeout)
		except FileNotFoundError:
			raise AdapterError(f"Program not found: {args[0]}")
		except subprocess.TimeoutExpired:
			raise AdapterError(f"{key} timed out after {self.timeout:.0f}s")
		out = (cp.stdout or "").strip()
		if cp.returncode != 0:
			raise AdapterError((cp.stderr or out or f"exit code {cp.returncode}").strip()[:400])
		return _parse(out)

	def wait_for_card(self, timeout, purpose="issue"):
		# Optional presence check; many vendor tools wait for the card themselves.
		if not self.sec.get("card_present_cmd"):
			return "PENDING"
		end = time.time() + timeout
		while time.time() < end:
			try:
				r = self._run("card_present_cmd")
				if r and r.get("uid"):
					self.current = r["uid"]
					return self.current
			except AdapterError:
				pass
			time.sleep(0.5)
		return None

	def _need_uid(self, r):
		r = dict(r or {})
		if not r.get("uid") or r.get("uid") == "PENDING":
			if self.current:
				r["uid"] = self.current
			else:
				raise AdapterError("Vendor program did not return a card uid")
		return r

	def issue_guest_card(self, p):
		return self._need_uid(self._run("issue_guest_cmd", p))

	def issue_staff_card(self, p):
		return self._need_uid(self._run("issue_staff_cmd", p))

	def read_card(self):
		return self._need_uid(self._run("read_cmd"))

	def erase_card(self):
		return self._need_uid(self._run("erase_cmd"))


class _Default(dict):
	def __missing__(self, key):
		return ""


def _parse(out):
	if not out:
		return {}
	try:
		j = json.loads(out.splitlines()[-1])
		if isinstance(j, dict):
			return j
	except ValueError:
		pass
	res = {}
	for line in out.splitlines():
		if "=" in line:
			k, v = line.split("=", 1)
			res[k.strip().lower()] = v.strip()
	return res
