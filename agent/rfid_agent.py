#!/usr/bin/env python3
"""
Hospitality RFID encoder agent.

Runs on the front-desk PC that has the hotel lock card encoder plugged in.
Pulls encode jobs from ERPNext, drives the encoder through an adapter, and
reports the result back.

    python rfid_agent.py --config config.ini
    python rfid_agent.py --config config.ini --test     # check login + encoder, then exit

Standard library only (adapters may need extra packages - see requirements.txt).
"""

import argparse
import configparser
import json
import logging
import os
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from adapters import AdapterError, load_adapter  # noqa: E402

VERSION = "0.1.0"
log = logging.getLogger("rfid_agent")


class ERPNext:
	def __init__(self, url, api_key, api_secret, verify_ssl=True, timeout=20):
		self.base = url.rstrip("/")
		self.auth = f"token {api_key}:{api_secret}"
		self.timeout = timeout
		self.ctx = None if verify_ssl else ssl._create_unverified_context()

	def call(self, method, **kwargs):
		url = f"{self.base}/api/method/hospitality_rfid.api.agent.{method}"
		body = json.dumps(kwargs, default=str).encode()
		req = urllib.request.Request(
			url,
			data=body,
			method="POST",
			headers={
				"Authorization": self.auth,
				"Content-Type": "application/json",
				"Accept": "application/json",
				"User-Agent": f"hospitality-rfid-agent/{VERSION}",
			},
		)
		try:
			with urllib.request.urlopen(req, timeout=self.timeout, context=self.ctx) as r:
				data = json.loads(r.read().decode() or "{}")
		except urllib.error.HTTPError as e:
			detail = e.read().decode(errors="replace")
			try:
				j = json.loads(detail)
				msgs = j.get("_server_messages")
				if msgs:
					detail = "; ".join(json.loads(m).get("message", m) for m in json.loads(msgs))
				else:
					detail = j.get("exception") or j.get("exc_type") or detail[:300]
			except Exception:
				detail = detail[:300]
			raise RuntimeError(f"HTTP {e.code} on {method}: {detail}") from None
		return data.get("message")


class Agent:
	def __init__(self, cfg):
		self.cfg = cfg
		s = cfg["server"]
		self.api = ERPNext(
			s["url"], s["api_key"], s["api_secret"], s.getboolean("verify_ssl", fallback=True)
		)
		e = cfg["encoder"]
		self.encoder = e["name"]
		self.poll = e.getfloat("poll_interval", fallback=1.5)
		self.card_wait = e.getfloat("card_wait_timeout", fallback=45)
		self.removal_wait = e.getfloat("removal_wait_timeout", fallback=20)
		self.heartbeat_every = e.getfloat("heartbeat_interval", fallback=20)
		self.adapter_name = e.get("adapter", "simulator")
		self.adapter = load_adapter(self.adapter_name, cfg)
		self._last_hb = 0
		self.server_job_timeout = 90

	# ------------------------------------------------------------------ helpers
	def heartbeat(self, force=False):
		if not force and time.time() - self._last_hb < self.heartbeat_every:
			return
		r = self.api.call(
			"heartbeat",
			encoder=self.encoder,
			adapter=self.adapter.describe(),
			agent_version=VERSION,
			host_name=socket.gethostname(),
		)
		self._last_hb = time.time()
		if r:
			self.server_job_timeout = int(r.get("job_timeout_seconds") or 90)
		return r

	def progress(self, job, msg):
		log.info("[%s] %s", job["job"], msg)
		try:
			self.api.call("job_progress", encoder=self.encoder, job=job["job"], message=msg)
		except Exception as e:  # progress is best-effort
			log.debug("progress failed: %s", e)

	def card_timeout(self):
		# Leave the server a margin so it doesn't mark the job failed under us.
		return max(10, min(self.card_wait, self.server_job_timeout - 15))

	# ------------------------------------------------------------------ job handling
	def run_job(self, job):
		action = job["action"]
		p = job.get("payload") or {}
		seq, total = job.get("card_seq") or 1, job.get("total_cards") or 1

		if action in ("Issue Guest Card", "Issue Staff Card"):
			what = f"card {seq} of {total}" if total > 1 else "a blank card"
			room = f" for room {p.get('room')}" if p.get("room") else ""
			self.progress(job, f"Place {what}{room} on the encoder…")
		else:
			self.progress(job, "Place the card on the encoder…")

		purpose = {"Read Card": "read", "Erase Card": "erase"}.get(action, "issue")
		uid = self.adapter.wait_for_card(self.card_timeout(), purpose=purpose)
		if not uid:
			raise AdapterError("No card was placed on the encoder in time")

		if action == "Issue Guest Card":
			self.progress(job, f"Encoding card {seq} of {total}…")
			result = self.adapter.issue_guest_card(p)
		elif action == "Issue Staff Card":
			self.progress(job, f"Encoding {p.get('card_type')} card…")
			result = self.adapter.issue_staff_card(p)
		elif action == "Read Card":
			result = self.adapter.read_card()
		elif action == "Erase Card":
			self.progress(job, "Erasing card…")
			result = self.adapter.erase_card()
		else:
			raise AdapterError(f"Unsupported action {action}")

		result = dict(result or {})
		result.setdefault("uid", uid)
		self.adapter.beep(ok=True)

		if seq < total:
			self.progress(job, f"Card {seq} done – remove it and place card {seq + 1}.")
			self.adapter.wait_for_removal(self.removal_wait)
		return result

	def process(self, job):
		log.info("Job %s: %s (%s/%s)", job["job"], job["action"], job.get("card_seq"), job.get("total_cards"))
		try:
			result = self.run_job(job)
			resp = self.api.call("complete_job", encoder=self.encoder, job=job["job"], success=1, result=result)
			log.info("Job %s completed: uid=%s server=%s", job["job"], result.get("uid"), resp)
			if resp and not resp.get("accepted"):
				log.warning(
					"Server rejected the result (job is %s). The card was encoded - erase it and retry.",
					resp.get("status"),
				)
		except Exception as e:
			log.error("Job %s failed: %s", job["job"], e)
			try:
				self.adapter.beep(ok=False)
			except Exception:
				pass
			try:
				self.api.call("complete_job", encoder=self.encoder, job=job["job"], success=0, error=str(e)[:500])
			except Exception as e2:
				log.error("Could not report failure: %s", e2)

	# ------------------------------------------------------------------ main loop
	def run_forever(self):
		log.info("Agent %s starting: encoder=%s adapter=%s", VERSION, self.encoder, self.adapter.describe())
		self.adapter.open()
		backoff = self.poll
		try:
			while True:
				try:
					self.heartbeat()
					job = self.api.call("claim_job", encoder=self.encoder)
					backoff = self.poll
					if job:
						self.process(job)
						continue  # immediately look for the next card in the batch
				except Exception as e:
					log.warning("Server error: %s", e)
					backoff = min(backoff * 2, 30)
				time.sleep(backoff)
		finally:
			self.adapter.close()

	def self_test(self):
		print("Server login + encoder registration...", end=" ")
		print("OK", self.heartbeat(force=True))
		print("Opening adapter", self.adapter.describe(), "...", end=" ")
		self.adapter.open()
		print("OK")
		print(f"Place a card on the encoder within {self.card_wait:.0f}s to test reading...")
		uid = self.adapter.wait_for_card(self.card_wait, purpose="read")
		print("Card UID:", uid or "(none)")
		if uid:
			print("Read:", self.adapter.read_card())
		self.adapter.close()


def main():
	ap = argparse.ArgumentParser()
	ap.add_argument("--config", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.ini"))
	ap.add_argument("--test", action="store_true", help="check connection and encoder, then exit")
	args = ap.parse_args()

	cfg = configparser.ConfigParser(interpolation=None)
	if not cfg.read(args.config, encoding="utf-8"):
		sys.exit(f"Config not found: {args.config} (copy config.example.ini)")

	logfile = cfg.get("agent", "log_file", fallback="")
	handlers = [logging.StreamHandler()]
	if logfile:
		from logging.handlers import RotatingFileHandler

		handlers.append(RotatingFileHandler(logfile, maxBytes=2_000_000, backupCount=5, encoding="utf-8"))
	logging.basicConfig(
		level=cfg.get("agent", "log_level", fallback="INFO").upper(),
		format="%(asctime)s %(levelname)s %(message)s",
		handlers=handlers,
	)

	agent = Agent(cfg)
	if args.test:
		agent.self_test()
	else:
		agent.run_forever()


if __name__ == "__main__":
	main()
