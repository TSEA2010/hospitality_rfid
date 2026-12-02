"""Endpoints called by the encoder agent running on the front-desk PC.

Auth: standard Frappe token auth (Authorization: token <api_key>:<api_secret>)
for a user with the "RFID Agent" role (or System Manager).
"""

import json

import frappe
from frappe import _
from frappe.utils import cint, now_datetime

from hospitality_rfid.api import core


def _check_agent(encoder):
	roles = frappe.get_roles()
	if "RFID Agent" not in roles and "System Manager" not in roles:
		frappe.throw(_("Not permitted: RFID Agent role required"), frappe.PermissionError)
	enc = frappe.db.get_value("RFID Encoder", encoder, ["name", "enabled", "agent_user"], as_dict=True)
	if not enc:
		frappe.throw(_("Unknown encoder {0}. Create it under RFID Encoder first.").format(encoder))
	if enc.agent_user and enc.agent_user != frappe.session.user:
		frappe.throw(_("Encoder {0} is bound to another agent user").format(encoder), frappe.PermissionError)
	return enc


def _touch(encoder, **extra):
	values = {"last_seen": now_datetime(), "status": "Online"}
	values.update({k: v for k, v in extra.items() if v})
	frappe.db.set_value("RFID Encoder", encoder, values, update_modified=False)


@frappe.whitelist(methods=["POST"])
def heartbeat(encoder, adapter=None, agent_version=None, host_name=None):
	enc = _check_agent(encoder)
	_touch(encoder, adapter=adapter, agent_version=agent_version, host_name=host_name)
	s = core.settings()
	return {
		"enabled": cint(enc.enabled) and cint(s.enabled),
		"job_timeout_seconds": cint(s.job_timeout_seconds) or 90,
		"server_time": str(now_datetime()),
	}


@frappe.whitelist(methods=["POST"])
def claim_job(encoder):
	"""Atomically take the oldest queued job for this encoder."""
	enc = _check_agent(encoder)
	_touch(encoder)
	if not cint(enc.enabled) or not cint(core.settings().enabled):
		return None

	rows = frappe.db.sql(
		"""select name from `tabRFID Encode Job`
		where encoder=%s and status='Queued'
		order by creation asc, card_seq asc limit 1 for update""",
		(encoder,),
	)
	if not rows:
		return None
	job = frappe.get_doc("RFID Encode Job", rows[0][0])
	job.status = "Processing"
	job.claimed_on = now_datetime()
	job.attempts = cint(job.attempts) + 1
	job.save(ignore_permissions=True)
	core.publish(job, _("Encoder picked up card {0} of {1}").format(job.card_seq, job.total_cards))
	frappe.db.commit()

	return {
		"job": job.name,
		"action": job.action,
		"card_seq": job.card_seq,
		"total_cards": job.total_cards,
		"payload": json.loads(job.payload or "{}"),
	}


@frappe.whitelist(methods=["POST"])
def job_progress(encoder, job, message):
	"""Agent status text shown live at the front desk (e.g. 'Place card 2 of 3 on the encoder')."""
	_check_agent(encoder)
	doc = frappe.get_doc("RFID Encode Job", job)
	if doc.encoder != encoder:
		frappe.throw(_("Job does not belong to this encoder"))
	core.publish(doc, message)
	return True


@frappe.whitelist(methods=["POST"])
def complete_job(encoder, job, success, result=None, error=None):
	_check_agent(encoder)
	doc = frappe.get_doc("RFID Encode Job", job)
	if doc.encoder != encoder:
		frappe.throw(_("Job does not belong to this encoder"))
	if doc.status not in ("Processing", "Queued"):
		# Already timed out / cancelled; tell the agent so it can log it.
		return {"accepted": False, "status": doc.status}

	if isinstance(result, str):
		result = json.loads(result or "{}")
	result = result or {}

	doc.completed_on = now_datetime()
	if cint(success):
		try:
			core.handle_success(doc, result)
			doc.status = "Completed"
			doc.error = None
		except Exception as e:
			frappe.db.rollback()
			doc.reload()
			doc.completed_on = now_datetime()
			doc.status = "Failed"
			doc.error = _("Card was encoded but ERPNext could not record it: {0}").format(e)
			frappe.log_error(title="RFID complete_job", message=frappe.get_traceback())
	else:
		doc.status = "Failed"
		doc.error = error or _("Unknown agent error")

	doc.result = json.dumps(result, indent=1, default=str)
	doc.save(ignore_permissions=True)
	core.publish(doc)

	# A failed card in a batch stops the rest so the clerk can retry cleanly.
	if doc.status == "Failed" and cint(doc.total_cards) > 1:
		for name in frappe.get_all(
			"RFID Encode Job", {"batch_id": doc.batch_id, "status": "Queued"}, pluck="name"
		):
			j = frappe.get_doc("RFID Encode Job", name)
			j.status = "Cancelled"
			j.error = _("Cancelled because card {0} failed").format(doc.card_seq)
			j.save(ignore_permissions=True)
			core.publish(j)

	frappe.db.commit()
	return {"accepted": True, "status": doc.status, "key_card": doc.key_card}
