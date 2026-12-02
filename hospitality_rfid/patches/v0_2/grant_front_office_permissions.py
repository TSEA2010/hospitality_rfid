"""Let front-desk staff (Hospitality User) do what the Front Office console offers.

hospitality_core ships some DocTypes as System Manager-only, so receptionists can't
update housekeeping status (Hotel Room), log lost property, or see rate plans.
Adds Custom DocPerm rows (Role Permission Manager) - no core files are changed."""

import frappe
from frappe.permissions import add_permission, update_permission_property

ROLE = "Hospitality User"
GRANTS = {
	"Hotel Room": ("read", "write"),
	"Lost and Found Item": ("read", "write", "create"),
	"Room Rate Plan": ("read",),
	"Hotel Maintenance Request": ("read", "write", "create"),
	"Room Key Card": ("read",),
}


def execute():
	if not frappe.db.exists("Role", ROLE):
		return
	for doctype, ptypes in GRANTS.items():
		if not frappe.db.exists("DocType", doctype):
			continue
		add_permission(doctype, ROLE, 0, ptypes[0])
		for ptype in ptypes:
			update_permission_property(doctype, ROLE, 0, ptype, 1, validate=False)
	frappe.clear_cache()
