# Copyright (c) 2026, TSEA and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, cstr, get_time


class RFIDLockSettings(Document):
	def validate(self):
		t = cstr(self.default_checkout_time).strip() or "12:00"
		try:
			self.default_checkout_time = get_time(t).strftime("%H:%M")
		except Exception:
			frappe.throw(_("Card Expiry Time must be HH:MM, e.g. 12:00"))
		if cint(self.max_cards_per_reservation) < 1:
			self.max_cards_per_reservation = 1
		if cint(self.default_cards_per_check_in) < 1:
			self.default_cards_per_check_in = 1
		if cint(self.default_cards_per_check_in) > cint(self.max_cards_per_reservation):
			frappe.throw(_("Default cards per check-in cannot exceed the max active cards."))
		if cint(self.job_timeout_seconds) < 30:
			self.job_timeout_seconds = 30
		if cint(self.grace_minutes) < 0:
			self.grace_minutes = 0

	def on_update(self):
		frappe.clear_document_cache("RFID Lock Settings", "RFID Lock Settings")
