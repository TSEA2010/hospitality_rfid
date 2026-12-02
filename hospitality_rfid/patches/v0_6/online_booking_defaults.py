"""Save Online Booking Settings once so its defaults (enabled, limits, texts) exist."""

import frappe


def execute():
	s = frappe.get_single("Online Booking Settings")
	if not s.page_title:
		meta = frappe.get_meta("Online Booking Settings")
		for df in meta.fields:
			if df.default and s.get(df.fieldname) in (None, ""):
				s.set(df.fieldname, df.default)
	s.save(ignore_permissions=True)
