"""Board Type / Room Type Board Rates were first created by hand (developer mode) under the
Hospitality Core module on some sites. They now ship with hospitality_rfid: re-home them
before model sync so this app owns them. Existing rows and Link values are kept."""

import frappe

DOCTYPES = ("Board Type", "Room Type Board Rates")


def execute():
	for dt in DOCTYPES:
		if frappe.db.exists("DocType", dt):
			frappe.db.set_value("DocType", dt, {"module": "Hospitality RFID", "custom": 0}, update_modified=False)
