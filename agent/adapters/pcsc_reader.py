"""PC/SC contactless reader (e.g. ACS ACR122U, ACR1252U, HID Omnikey 5x22).

Reads the card UID with the standard PC/SC "Get Data" APDU (FF CA 00 00 00).
It CANNOT write door-lock data - lock data formats are proprietary to each lock
vendor. Use it for:
  * Read Card  - identify whose card it is / is it still valid
  * POS / bar  - tap the guest's key to find the room
  * testing the whole ERPNext flow with real cards before the vendor SDK is wired in
  * lock systems that whitelist card UIDs (set allow_uid_only_issue = true)

pip install pyscard
"""

import time

from . import AdapterError, BaseAdapter

GET_UID = [0xFF, 0xCA, 0x00, 0x00, 0x00]
BUZZER_OFF = None


class PCSCAdapter(BaseAdapter):
	name = "pcsc"

	def __init__(self, cfg):
		super().__init__(cfg)
		sec = cfg["pcsc"] if cfg.has_section("pcsc") else {}
		self.reader_match = (sec.get("reader") or "").lower()
		self.allow_uid_only_issue = str(sec.get("allow_uid_only_issue", "false")).lower() in ("1", "true", "yes")
		self.reader = None
		self.current = None

	def describe(self):
		name = str(self.reader) if self.reader else "no reader"
		return f"pcsc ({name}){' uid-only-issue' if self.allow_uid_only_issue else ''}"

	def open(self):
		try:
			from smartcard.System import readers
		except ImportError:
			raise SystemExit("pyscard is not installed: pip install pyscard")
		rs = readers()
		if not rs:
			raise SystemExit("No PC/SC readers found. Is the reader plugged in and its driver installed?")
		for r in rs:
			if not self.reader_match or self.reader_match in str(r).lower():
				self.reader = r
				return
		raise SystemExit(f"No reader matching '{self.reader_match}'. Found: {[str(r) for r in rs]}")

	def _uid(self):
		from smartcard.Exceptions import CardConnectionException, NoCardException

		try:
			conn = self.reader.createConnection()
			conn.connect()
			data, sw1, sw2 = conn.transmit(GET_UID)
			conn.disconnect()
		except (NoCardException, CardConnectionException):
			return None
		if (sw1, sw2) != (0x90, 0x00):
			return None
		return "".join(f"{b:02X}" for b in data)

	def wait_for_card(self, timeout, purpose="issue"):
		end = time.time() + timeout
		while time.time() < end:
			uid = self._uid()
			if uid:
				self.current = uid
				return uid
			time.sleep(0.25)
		return None

	def wait_for_removal(self, timeout):
		end = time.time() + timeout
		while time.time() < end and self._uid():
			time.sleep(0.25)

	def issue_guest_card(self, p):
		if not self.allow_uid_only_issue:
			raise AdapterError(
				"The PC/SC adapter can only read card UIDs, it cannot program door-lock data. "
				"Use the vendor_dll / vendor_cli adapter, or set allow_uid_only_issue = true "
				"if your locks work from a UID whitelist."
			)
		return {"uid": self.current, "decoded": {"mode": "uid-only"}}

	def issue_staff_card(self, p):
		return self.issue_guest_card(p)

	def read_card(self):
		return {"uid": self.current}

	def erase_card(self):
		# Nothing to erase on the card itself; ERPNext marks the record as returned.
		return {"uid": self.current}
