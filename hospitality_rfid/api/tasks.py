import frappe
from frappe import _
from frappe.utils import add_to_date, cint, now_datetime

from hospitality_rfid.api import core


def housekeeping():
	if not frappe.db.exists("DocType", "RFID Lock Settings"):
		return
	s = core.settings()
	now = now_datetime()

	# 1. Expire cards past their validity
	for name in frappe.get_all(
		"Room Key Card", {"status": core.ACTIVE, "valid_to": ["<", now]}, pluck="name"
	):
		frappe.db.set_value(
			"Room Key Card", name, {"status": "Expired", "revoke_reason": _("Validity ended")}
		)

	# 2. Fail jobs stuck in Processing
	timeout = cint(s.job_timeout_seconds) or 90
	for name in frappe.get_all(
		"RFID Encode Job",
		{"status": "Processing", "claimed_on": ["<", add_to_date(now, seconds=-timeout)]},
		pluck="name",
	):
		_fail(name, _("Timed out waiting for the encoder agent"))

	# 3. Drop queued jobs nobody picked up (encoder agent offline)
	expiry = cint(s.queued_job_expiry_minutes) or 10
	for name in frappe.get_all(
		"RFID Encode Job",
		{"status": "Queued", "creation": ["<", add_to_date(now, minutes=-expiry)]},
		pluck="name",
	):
		_fail(name, _("Not picked up by the encoder agent within {0} minutes").format(expiry))

	# 4. Encoders that stopped sending heartbeats
	offline_after = cint(s.encoder_offline_after_seconds) or 60
	frappe.db.sql(
		"""update `tabRFID Encoder` set status='Offline'
		where status='Online' and (last_seen is null or last_seen < %s)""",
		(add_to_date(now, seconds=-offline_after),),
	)
	frappe.db.commit()


def _fail(name, reason):
	job = frappe.get_doc("RFID Encode Job", name)
	job.status = "Failed"
	job.error = reason
	job.completed_on = now_datetime()
	job.save(ignore_permissions=True)
	core.publish(job)
