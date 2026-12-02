"""Simulated encoder for testing the full ERPNext flow without hardware.

Issue jobs get a fresh random card each time; Read / Erase use the last card
encoded (as if the clerk put the same card back). Cards are kept in a JSON file
so reads survive restarts.
"""

import json
import os
import secrets
import time

from . import AdapterError, BaseAdapter


class SimulatorAdapter(BaseAdapter):
	name = "simulator"

	def __init__(self, cfg):
		super().__init__(cfg)
		sec = cfg["simulator"] if cfg.has_section("simulator") else {}
		here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
		self.state_file = sec.get("state_file") or os.path.join(here, "simulator_cards.json")
		self.delay = float(sec.get("card_delay", 1.0))
		self.fail_every = int(sec.get("fail_every", 0))  # >0: every Nth card fails (to test errors)
		self._count = 0
		self.current = None
		self.cards = {}

	def open(self):
		if os.path.exists(self.state_file):
			with open(self.state_file, encoding="utf-8") as f:
				data = json.load(f)
			self.cards = data.get("cards", {})
			self.current = data.get("last")

	def _save(self):
		with open(self.state_file, "w", encoding="utf-8") as f:
			json.dump({"cards": self.cards, "last": self.current}, f, indent=1)

	def wait_for_card(self, timeout, purpose="issue"):
		time.sleep(min(self.delay, timeout))
		if purpose == "issue" or not self.current:
			self.current = secrets.token_hex(4).upper()
		return self.current

	def wait_for_removal(self, timeout):
		time.sleep(min(self.delay / 2, timeout))

	def _write(self, data):
		self._count += 1
		if self.fail_every and self._count % self.fail_every == 0:
			raise AdapterError("Simulated encoder write error")
		self.cards[self.current] = data
		self._save()
		return {"uid": self.current, "vendor_card_no": str(len(self.cards)), "decoded": data}

	def issue_guest_card(self, p):
		return self._write(
			{
				"type": "Guest",
				"room": p.get("lock_code"),
				"building": p.get("building"),
				"floor": p.get("floor"),
				"from": p.get("valid_from"),
				"to": p.get("valid_to"),
				"override": bool(p.get("override_previous")),
			}
		)

	def issue_staff_card(self, p):
		return self._write(
			{"type": p.get("card_type"), "floor": p.get("floor"), "from": p.get("valid_from"), "to": p.get("valid_to")}
		)

	def read_card(self):
		return {"uid": self.current, "decoded": self.cards.get(self.current, {"blank": True})}

	def erase_card(self):
		self.cards.pop(self.current, None)
		self._save()
		return {"uid": self.current}
