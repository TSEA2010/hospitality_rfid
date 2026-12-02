# Copyright (c) 2026, TSEA and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document


class RoomKeyCard(Document):
	def before_insert(self):
		if not self.flags.ignore_permissions:
			frappe.throw(_("Key cards are created by encoding a card at an RFID Encoder."))
