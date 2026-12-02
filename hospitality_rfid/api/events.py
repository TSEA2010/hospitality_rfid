import frappe
from frappe import _
from frappe.utils import cint, get_datetime, getdate

from hospitality_rfid.api import core


def reservation_on_update(doc, method=None):
	"""Stay extended/shortened while checked in -> cards need re-encoding with the new expiry."""
	if doc.status != "Checked In":
		return
	try:
		if not cint(core.settings().enabled):
			return
	except Exception:
		return

	before = doc.get_doc_before_save()
	if not before or getdate(before.departure_date) == getdate(doc.departure_date):
		return

	new_expiry = core.expected_valid_to(doc)
	stale = frappe.get_all(
		"Room Key Card",
		filters={"reservation": doc.name, "status": core.ACTIVE},
		fields=["name", "valid_to"],
	)
	stale = [c for c in stale if c.valid_to and get_datetime(c.valid_to) != new_expiry]
	if stale:
		frappe.msgprint(
			_(
				"Departure date changed. {0} active key card(s) still expire on the old date. "
				"Use <b>Key Cards → Re-encode for New Dates</b> with the guest's cards."
			).format(len(stale)),
			title=_("Key Cards"),
			indicator="orange",
		)
