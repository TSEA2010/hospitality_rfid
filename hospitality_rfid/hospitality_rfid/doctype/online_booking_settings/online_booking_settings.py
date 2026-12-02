# Copyright (c) 2026, TSEA and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint


class OnlineBookingSettings(Document):
	def validate(self):
		domains = []
		for line in (self.allowed_domains or "").replace(",", "\n").splitlines():
			line = line.strip().rstrip("/")
			if not line:
				continue
			if not line.startswith(("http://", "https://")):
				line = "https://" + line
			if " " in line or ";" in line or "'" in line:
				frappe.throw(_("Invalid domain: {0}").format(line))
			domains.append(line)
		self.allowed_domains = "\n".join(dict.fromkeys(domains))
		self.max_nights = max(1, cint(self.max_nights) or 30)
		self.max_advance_days = max(1, cint(self.max_advance_days) or 365)

	def on_update(self):
		frappe.clear_document_cache("Online Booking Settings", "Online Booking Settings")
