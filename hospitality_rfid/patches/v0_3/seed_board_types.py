"""Create the common board types if the site has none yet; backfill names on
board types that were created before the Board Type Name field existed."""

import frappe

DEFAULTS = [
	("Room Only", "Room only, no meals", 0, 0, 0),
	("Bed & Breakfast", "Room with breakfast", 1, 0, 0),
	("Half Board", "Breakfast and dinner", 1, 0, 1),
	("Full Board", "Breakfast, lunch and dinner", 1, 1, 1),
	("All Inclusive", "All meals and selected drinks", 1, 1, 1),
]


def execute():
	frappe.db.sql(
		"""update `tabBoard Type` set board_type_name = name
		where board_type_name is null or board_type_name = ''"""
	)
	if frappe.db.count("Board Type"):
		return
	for name, desc, b, l, d in DEFAULTS:
		frappe.get_doc(
			{
				"doctype": "Board Type",
				"board_type_name": name,
				"description": desc,
				"includes_breakfast": b,
				"includes_lunch": l,
				"includes_dinner": d,
			}
		).insert(ignore_permissions=True)
