"""Add 'Front Office' to the desk user dropdown (Navbar Settings) -> /front-office."""

import frappe

LABEL = "Front Office"


def execute():
	settings = frappe.get_single("Navbar Settings")
	if any(row.item_label == LABEL for row in settings.settings_dropdown):
		return
	row = settings.append(
		"settings_dropdown",
		{"item_label": LABEL, "item_type": "Route", "route": "/front-office", "is_standard": 0},
	)
	# put it near the top of the dropdown
	settings.settings_dropdown.remove(row)
	settings.settings_dropdown.insert(1, row)
	for i, r in enumerate(settings.settings_dropdown, 1):
		r.idx = i
	settings.save(ignore_permissions=True)
