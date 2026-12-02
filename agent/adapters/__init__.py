"""Encoder adapters.

An adapter turns the vendor-neutral job payload from ERPNext into calls to a
specific lock system's encoder (vendor DLL, vendor command-line tool, PC/SC...).

Payload keys for guest cards (all strings unless noted):
    room, lock_code, building, floor, lock_id
    valid_from, valid_to          "YYYY-MM-DD HH:MM:SS" (hotel local time)
    guest, guest_name, reservation
    override_previous (bool)      True = new guest key: lock rejects all earlier guest cards
    card_seq, total_cards (int), batch_id
Staff cards add: card_type (Master/Floor/Housekeeping/Emergency), holder_name, holder_user.

Every issue/read/erase method returns a dict that must contain "uid".
Optional keys: vendor_card_no, decoded (dict of whatever the card says).
"""

from datetime import datetime


class AdapterError(Exception):
	pass


def parse_dt(value):
	return datetime.strptime(str(value)[:19], "%Y-%m-%d %H:%M:%S")


class BaseAdapter:
	name = "base"

	def __init__(self, cfg):
		self.cfg = cfg

	def describe(self):
		return self.name

	def open(self):
		pass

	def close(self):
		pass

	def wait_for_card(self, timeout, purpose="issue"):
		"""Block until a card is on the encoder; return its UID (hex string) or None on timeout."""
		raise NotImplementedError

	def wait_for_removal(self, timeout):
		pass

	def issue_guest_card(self, payload):
		raise NotImplementedError

	def issue_staff_card(self, payload):
		raise AdapterError(f"{self.name} adapter does not support staff cards")

	def read_card(self):
		raise NotImplementedError

	def erase_card(self):
		raise NotImplementedError

	def beep(self, ok=True):
		pass


def load_adapter(name, cfg):
	name = (name or "simulator").strip().lower()
	if name == "simulator":
		from .simulator import SimulatorAdapter as A
	elif name == "pcsc":
		from .pcsc_reader import PCSCAdapter as A
	elif name == "vendor_cli":
		from .vendor_cli import VendorCLIAdapter as A
	elif name == "vendor_dll":
		from .vendor_dll import VendorDLLAdapter as A
	else:
		raise SystemExit(f"Unknown adapter '{name}'. Use simulator, pcsc, vendor_cli or vendor_dll.")
	return A(cfg)
