"""Front-desk endpoints: issue / duplicate / read / erase / lost cards."""

import frappe
from frappe import _
from frappe.utils import add_to_date, cint, get_datetime, now_datetime

from hospitality_rfid.api import core

FRONTDESK_ROLES = ("Hospitality User", "Frontdesk Supervisor", "System Manager")
SUPERVISOR_ROLES = ("Frontdesk Supervisor", "System Manager")


def _require(roles):
	if frappe.session.user == "Administrator":
		return
	if not set(roles) & set(frappe.get_roles()):
		frappe.throw(_("Not permitted"), frappe.PermissionError)


@frappe.whitelist()
def get_ui_context(reservation=None):
	"""Everything the reservation form needs to render the Key Cards section."""
	_require(FRONTDESK_ROLES)
	s = core.settings()
	encoders = frappe.get_all(
		"RFID Encoder",
		filters={"enabled": 1},
		fields=["name", "status", "hotel_reception", "last_seen"],
		order_by="name asc",
	)
	ctx = {
		"enabled": cint(s.enabled),
		"auto_prompt_on_check_in": cint(s.auto_prompt_on_check_in),
		"prompt_on_room_move": cint(s.prompt_on_room_move),
		"default_cards": cint(s.default_cards_per_check_in) or 1,
		"max_cards": cint(s.max_cards_per_reservation) or 4,
		"encoders": encoders,
		"cards": [],
	}
	if reservation and frappe.db.exists("Hotel Reservation", reservation):
		res = frappe.get_doc("Hotel Reservation", reservation)
		ctx["expected_valid_to"] = core.fmt_dt(core.expected_valid_to(res))
		ctx["default_valid_to"] = core.fmt_dt(core.default_valid_to(res))
		ctx["now"] = core.fmt_dt(now_datetime())
		ctx["cards"] = frappe.get_all(
			"Room Key Card",
			filters={"reservation": reservation},
			fields=["name", "card_uid", "card_seq", "status", "room", "valid_from", "valid_to", "issued_on", "issued_by", "revoke_reason"],
			order_by="creation desc",
		)
		ctx["pending_jobs"] = frappe.get_all(
			"RFID Encode Job",
			filters={"reservation": reservation, "status": ["in", ["Queued", "Processing"]]},
			fields=["name", "batch_id", "status", "card_seq", "total_cards", "encoder"],
		)
	return ctx


@frappe.whitelist()
def issue_guest_cards(reservation, encoder, count=1, valid_to=None, override_previous=1, reencode=0):
	"""override_previous=1: new key (check-in, room move, lost card) - older cards stop working.
	override_previous=0: duplicate key - existing cards keep working.
	reencode=1: re-write the guest's existing cards (e.g. new departure date); skips the card limit."""
	_require(FRONTDESK_ROLES)
	return core.queue_guest_cards(reservation, encoder, count, valid_to, override_previous, reencode)


@frappe.whitelist()
def issue_staff_card(encoder, card_type, holder_name, valid_to, holder_user=None, floor=None, room=None):
	_require(SUPERVISOR_ROLES)
	core.ensure_enabled()
	core.validate_encoder(encoder)
	if card_type not in ("Master", "Floor", "Housekeeping", "Emergency"):
		frappe.throw(_("Invalid staff card type"))
	if card_type == "Floor" and not floor:
		frappe.throw(_("Floor is required for a Floor card"))
	valid_from = now_datetime().replace(second=0, microsecond=0)
	valid_to = get_datetime(valid_to)
	if valid_to <= valid_from:
		frappe.throw(_("Card expiry must be in the future."))
	payload = {
		"card_type": card_type,
		"holder_name": holder_name,
		"holder_user": holder_user,
		"floor": floor,
		"valid_from": core.fmt_dt(valid_from),
		"valid_to": core.fmt_dt(valid_to),
		"card_seq": 1,
		"total_cards": 1,
	}
	if room:
		payload.update(core.room_lock_info(room))
	job = core.make_job(
		core.STAFF_ISSUE,
		encoder,
		payload=payload,
		card_type=card_type,
		room=room,
		valid_from=valid_from,
		valid_to=valid_to,
	)
	return {"batch_id": job.batch_id, "jobs": [job.name]}


@frappe.whitelist()
def read_card(encoder):
	_require(FRONTDESK_ROLES)
	core.ensure_enabled()
	core.validate_encoder(encoder)
	job = core.make_job(core.READ, encoder)
	return {"batch_id": job.batch_id, "jobs": [job.name]}


@frappe.whitelist()
def erase_card(encoder):
	_require(FRONTDESK_ROLES)
	core.ensure_enabled()
	core.validate_encoder(encoder)
	job = core.make_job(core.ERASE, encoder)
	return {"batch_id": job.batch_id, "jobs": [job.name]}


@frappe.whitelist()
def get_batch_status(batch_id):
	"""Polling fallback for when socket.io / realtime is not working."""
	_require(FRONTDESK_ROLES)
	names = frappe.get_all("RFID Encode Job", {"batch_id": batch_id}, pluck="name", order_by="card_seq asc")
	return [core.job_summary(frappe.get_doc("RFID Encode Job", n)) for n in names]


@frappe.whitelist()
def cancel_batch(batch_id):
	_require(FRONTDESK_ROLES)
	cancelled = []
	for name in frappe.get_all("RFID Encode Job", {"batch_id": batch_id, "status": "Queued"}, pluck="name"):
		job = frappe.get_doc("RFID Encode Job", name)
		job.status = "Cancelled"
		job.error = _("Cancelled by {0}").format(frappe.session.user)
		job.save(ignore_permissions=True)
		cancelled.append(name)
	return cancelled


@frappe.whitelist()
def report_lost(key_card, reason=None):
	"""Mark a card lost. The clerk should then issue a replacement in new-key mode,
	which makes the lock reject the lost card (offline locks can't be revoked remotely)."""
	_require(FRONTDESK_ROLES)
	card = frappe.get_doc("Room Key Card", key_card)
	if card.status != core.ACTIVE:
		frappe.throw(_("Only Active cards can be reported lost."))
	core.set_card_status(card.name, "Lost", reason or _("Reported lost"))
	return {"reservation": card.reservation, "room": card.room}


@frappe.whitelist()
def revoke_card(key_card, reason=None):
	_require(SUPERVISOR_ROLES)
	card = frappe.get_doc("Room Key Card", key_card)
	if card.status != core.ACTIVE:
		frappe.throw(_("Card is not Active."))
	core.set_card_status(card.name, "Revoked", reason or _("Revoked manually"))
	return True


@frappe.whitelist()
def lookup_card(uid):
	"""Find the stay a card belongs to - usable from POS (charge to room by tapping the key)."""
	_require(FRONTDESK_ROLES + ("Sales User", "Accounts User"))
	return core.lookup_card(uid)


@frappe.whitelist()
def default_staff_expiry():
	return core.fmt_dt(add_to_date(now_datetime(), days=30))
