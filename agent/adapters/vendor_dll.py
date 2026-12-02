"""Template adapter for a lock vendor's encoder SDK DLL (Windows, ctypes).

Most hotel lock brands sold in East Africa (ProUSB, Hune, Orbita, Be-Tech, ...)
ship a "lock SDK" DLL plus a PDF that documents functions roughly like:

    initialise / open the USB encoder
    write a guest card (hotel id, room/lock no, building, floor, start, end, "new guest" flag) -> card data
    read card (-> card type, room no, start/end)
    erase / cancel card
    buzzer

Function NAMES, argument ORDER, date formats and the hotel/system ID differ per
vendor AND per SDK version, so this file is a skeleton: fill in the four
methods marked TODO from your vendor's SDK manual. Keep everything else.

Notes
 * Many of these DLLs are 32-bit: run the agent with 32-bit Python, or wrap the
   DLL in a small 32-bit exe and use the vendor_cli adapter instead.
 * The DLL usually needs the hotel/system code the lock system was installed
   with (set hotel_id below) - get it from the vendor's front-desk software or
   the installer. Cards written with the wrong code will not open any door.
 * Close the vendor's own front-desk software first: only one program can hold
   the encoder.
"""

import ctypes
import time

from . import AdapterError, BaseAdapter, parse_dt


class VendorDLLAdapter(BaseAdapter):
	name = "vendor_dll"

	def __init__(self, cfg):
		super().__init__(cfg)
		if not cfg.has_section("vendor_dll"):
			raise SystemExit("[vendor_dll] section missing in config.ini")
		s = cfg["vendor_dll"]
		self.dll_path = s.get("dll_path")
		self.stdcall = s.get("calling_convention", "stdcall").lower() == "stdcall"
		self.hotel_id = s.get("hotel_id", "")
		self.port = s.getint("port", fallback=0)  # some SDKs take a USB/COM port index
		self.time_format = s.get("time_format", "%y%m%d%H%M", raw=True)
		self.dll = None
		self.current = None

	def describe(self):
		return f"vendor_dll ({self.dll_path})"

	# ------------------------------------------------------------------ plumbing
	def open(self):
		if not self.dll_path:
			raise SystemExit("[vendor_dll] dll_path is required")
		try:
			loader = ctypes.WinDLL if self.stdcall else ctypes.CDLL  # WinDLL only exists on Windows
			self.dll = loader(self.dll_path)
		except (OSError, AttributeError) as e:
			raise SystemExit(
				f"Could not load {self.dll_path}: {e}\n"
				"If the DLL is 32-bit, use 32-bit Python (or the vendor_cli adapter)."
			)
		self._init_encoder()

	def fn(self, name, restype=ctypes.c_int, argtypes=None):
		"""Look up an exported DLL function and declare its signature."""
		try:
			f = getattr(self.dll, name)
		except AttributeError:
			raise AdapterError(f"Function {name} not found in {self.dll_path} - check the SDK manual")
		f.restype = restype
		if argtypes is not None:
			f.argtypes = argtypes
		return f

	@staticmethod
	def out_buffer(size=128):
		return ctypes.create_string_buffer(size)

	def check(self, rc, what):
		"""Most SDKs return 0 for success. Adjust if yours differs."""
		if rc != 0:
			raise AdapterError(f"{what} failed (SDK return code {rc}) - see the SDK error table")

	def dt(self, value):
		return parse_dt(value).strftime(self.time_format).encode()

	# ------------------------------------------------------------------ card presence
	def wait_for_card(self, timeout, purpose="issue"):
		"""Poll the SDK's read function until a card is detected."""
		end = time.time() + timeout
		while time.time() < end:
			try:
				uid = self._read_uid()
			except AdapterError:
				uid = None
			if uid:
				self.current = uid
				return uid
			time.sleep(0.4)
		return None

	def wait_for_removal(self, timeout):
		end = time.time() + timeout
		while time.time() < end:
			try:
				if not self._read_uid():
					return
			except AdapterError:
				return
			time.sleep(0.4)

	def beep(self, ok=True):
		pass  # TODO optional: call the SDK buzzer function

	# ================================================================== TODO: vendor-specific
	def _init_encoder(self):
		"""TODO: open the USB encoder. Example shape:

		f = self.fn("InitEncoder", argtypes=[ctypes.c_int])
		self.check(f(self.port), "Encoder init")
		"""
		raise AdapterError("vendor_dll: implement _init_encoder() from your SDK manual")

	def _read_uid(self):
		"""TODO: return the card's serial/UID as a hex string, or None if no card.

		buf = self.out_buffer()
		rc = self.fn("ReadCardSerial", argtypes=[ctypes.c_int, ctypes.c_char_p])(self.port, buf)
		return buf.value.decode().strip() if rc == 0 and buf.value else None
		"""
		raise AdapterError("vendor_dll: implement _read_uid()")

	def issue_guest_card(self, p):
		"""TODO: write a guest card. Map payload -> SDK arguments, e.g.

		buf = self.out_buffer(256)
		f = self.fn("WriteGuestCard", argtypes=[ctypes.c_int, ctypes.c_char_p, ctypes.c_char_p,
		            ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p])
		rc = f(self.port,
		       self.hotel_id.encode(),
		       p["lock_code"].encode(),          # room / lock number as programmed in the lock
		       self.dt(p["valid_from"]),
		       self.dt(p["valid_to"]),
		       p.get("building", "1").encode(),
		       1 if p.get("override_previous") else 0,   # "new guest" / override flag
		       buf)
		self.check(rc, "Write guest card")
		return {"uid": self.current, "vendor_card_no": buf.value.decode()}
		"""
		raise AdapterError("vendor_dll: implement issue_guest_card()")

	def read_card(self):
		"""TODO: read and decode the card. Return at least {"uid": ...}; put whatever
		the SDK decodes (room, start, end, card type) in "decoded"."""
		return {"uid": self.current}

	def erase_card(self):
		"""TODO: call the SDK erase/cancel function, then return {"uid": self.current}."""
		raise AdapterError("vendor_dll: implement erase_card()")
