"""Shared logic for RFID key cards: job creation, completion handling, card state changes."""

import json

import frappe
from frappe import _
from frappe.utils import (
	add_to_date,
	cint,
	cstr,
	get_datetime,
	get_time,
	getdate,
	now_datetime,
	nowdate,
)

ACTIVE = "Active"
GUEST_ISSUE = "Issue Guest Card"
STAFF_ISSUE = "Issue Staff Card"
READ = "Read Card"
ERASE = "Erase Card"

REALTIME_EVENT = "rfid_job_update"


def fmt_dt(value):
	"""'YYYY-MM-DD HH:MM:SS' - same shape the DB returns, so the UI can compare strings."""
	return get_datetime(value).strftime("%Y-%m-%d %H:%M:%S") if value else None


def settings():
	return frappe.get_cached_doc("RFID Lock Settings")


def ensure_enabled():
	if not cint(settings().enabled):
		frappe.throw(_("RFID key cards are disabled in RFID Lock Settings."))


# --------------------------------------------------------------------------- rooms


def room_lock_info(room):
	r = frappe.db.get_value(
		"Hotel Room",
		room,
		["name", "room_number", "floor", "lock_room_code", "lock_building", "lock_floor", "lock_id"],
		as_dict=True,
	)
	if not r:
		frappe.throw(_("Hotel Room {0} not found").format(room))
	return {
		"room": r.name,
		"lock_code": (r.lock_room_code or r.room_number or r.name or "").strip(),
		"building": (r.lock_building or "1").strip(),
		"floor": (r.lock_floor or r.floor or "").strip(),
		"lock_id": (r.lock_id or "").strip(),
	}


def expected_valid_to(reservation_doc):
	"""Departure date + configured expiry time + grace minutes."""
	s = settings()
	try:
		t = get_time(cstr(s.default_checkout_time).strip() or "12:00")
	except Exception:
		t = get_time("12:00")
	dt = get_datetime(f"{getdate(reservation_doc.departure_date)} {t.strftime('%H:%M:%S')}")
	return add_to_date(dt, minutes=cint(s.grace_minutes))


def default_valid_to(reservation_doc):
	"""Expiry offered when issuing: normally expected_valid_to, but a guest still in-house
	after checkout time on departure day (late check-out) gets now + 2 hours."""
	exp = expected_valid_to(reservation_doc)
	now = now_datetime()
	return exp if exp > now else add_to_date(now, hours=2).replace(second=0, microsecond=0)


# --------------------------------------------------------------------------- encoders


def validate_encoder(encoder):
	if not encoder:
		frappe.throw(_("Select an RFID Encoder"))
	enc = frappe.db.get_value("RFID Encoder", encoder, ["name", "enabled", "status"], as_dict=True)
	if not enc:
		frappe.throw(_("RFID Encoder {0} not found").format(encoder))
	if not cint(enc.enabled):
		frappe.throw(_("RFID Encoder {0} is disabled").format(encoder))
	return enc


# --------------------------------------------------------------------------- jobs


def make_job(action, encoder, batch_id=None, card_seq=1, total_cards=1, payload=None, **fields):
	job = frappe.new_doc("RFID Encode Job")
	job.update(
		{
			"action": action,
			"encoder": encoder,
			"status": "Queued",
			"batch_id": batch_id or frappe.generate_hash(length=10),
			"card_seq": card_seq,
			"total_cards": total_cards,
			"requested_by": frappe.session.user,
			"payload": json.dumps(payload or {}, indent=1, default=str),
		}
	)
	job.update(fields)
	job.insert(ignore_permissions=True)
	return job


def job_summary(job):
	return {
		"job": job.name,
		"action": job.action,
		"status": job.status,
		"batch_id": job.batch_id,
		"card_seq": job.card_seq,
		"total_cards": job.total_cards,
		"card_uid": job.card_uid,
		"key_card": job.key_card,
		"error": job.error,
		"room": job.room,
		"reservation": job.reservation,
		"info": json.loads(job.result) if job.result else None,
	}


def publish(job, message=None):
	data = job_summary(job)
	if message:
		data["message"] = message
	frappe.publish_realtime(REALTIME_EVENT, data, user=job.requested_by, after_commit=True)


def queue_guest_cards(reservation, encoder, count=1, valid_to=None, override_previous=True, reencode=False):
	"""Create one Issue Guest Card job per card. Returns the batch id and job names."""
	ensure_enabled()
	validate_encoder(encoder)
	s = settings()
	res = frappe.get_doc("Hotel Reservation", reservation)

	allowed = res.status == "Checked In" or (
		res.status == "Reserved"
		and cint(s.allow_pre_encode_on_arrival_day)
		and getdate(res.arrival_date) == getdate(nowdate())
	)
	if not allowed:
		frappe.throw(_("Key cards can only be issued for Checked In reservations."))
	if not res.room:
		frappe.throw(_("Reservation has no room assigned."))

	count = cint(count) or 1
	max_cards = cint(s.max_cards_per_reservation) or 4
	if count > max_cards:
		frappe.throw(_("You can issue at most {0} cards at a time.").format(max_cards))
	if not cint(override_previous) and not cint(reencode):
		active = frappe.db.count("Room Key Card", {"reservation": res.name, "status": ACTIVE})
		if active + count > max_cards:
			frappe.throw(
				_("This reservation already has {0} active card(s); the limit is {1}.").format(active, max_cards)
			)

	valid_from = now_datetime().replace(second=0, microsecond=0)
	valid_to = get_datetime(valid_to) if valid_to else default_valid_to(res)
	if valid_to <= valid_from:
		frappe.throw(_("Card expiry must be in the future."))

	lock = room_lock_info(res.room)
	batch_id = frappe.generate_hash(length=10)
	jobs = []
	for seq in range(1, count + 1):
		payload = {
			**lock,
			"card_type": "Guest",
			"reservation": res.name,
			"guest": res.guest,
			"guest_name": frappe.db.get_value("Guest", res.guest, "full_name") or res.guest,
			"valid_from": fmt_dt(valid_from),
			"valid_to": fmt_dt(valid_to),
			# Offline locks cannot be revoked remotely: a card issued in "new guest" mode
			# makes the lock reject every guest card issued before it.
			"override_previous": bool(cint(override_previous)),
			"card_seq": seq,
			"total_cards": count,
			"batch_id": batch_id,
		}
		job = make_job(
			GUEST_ISSUE,
			encoder,
			batch_id=batch_id,
			card_seq=seq,
			total_cards=count,
			payload=payload,
			reservation=res.name,
			room=res.room,
			card_type="Guest",
			valid_from=valid_from,
			valid_to=valid_to,
			overrides_previous=cint(override_previous),
		)
		jobs.append(job.name)
	return {"batch_id": batch_id, "jobs": jobs, "valid_to": fmt_dt(valid_to)}


# --------------------------------------------------------------------------- job completion


def handle_success(job, result):
	"""Apply the result of a finished job to Room Key Card records."""
	uid = normalise_uid(result.get("uid"))
	job.card_uid = uid

	if job.action in (GUEST_ISSUE, STAFF_ISSUE):
		if not uid:
			frappe.throw(_("Agent did not return a card UID"))
		payload = json.loads(job.payload or "{}")

		if cint(job.overrides_previous) and job.reservation and cint(job.card_seq) == 1:
			# New-guest mode: earlier cards for this room no longer open the door.
			supersede_room_cards(job.room, exclude_batch=job.batch_id, reason=_("Superseded by new card {0}").format(uid))

		# Same physical card being re-encoded: retire its old record.
		for old in frappe.get_all("Room Key Card", {"card_uid": uid, "status": ACTIVE}, pluck="name"):
			set_card_status(old, "Erased", _("Card re-encoded by job {0}").format(job.name))

		card = frappe.new_doc("Room Key Card")
		card.update(
			{
				"card_uid": uid,
				"card_type": job.card_type or payload.get("card_type") or "Guest",
				"status": ACTIVE,
				"room": job.room or payload.get("room"),
				"lock_code": payload.get("lock_code"),
				"floor": payload.get("floor"),
				"reservation": job.reservation,
				"guest": payload.get("guest"),
				"holder_name": payload.get("holder_name") or payload.get("guest_name"),
				"holder_user": payload.get("holder_user"),
				"valid_from": job.valid_from,
				"valid_to": job.valid_to,
				"card_seq": job.card_seq,
				"overrides_previous": job.overrides_previous,
				"vendor_card_no": result.get("vendor_card_no"),
				"encoder": job.encoder,
				"encode_job": job.name,
				"issued_by": job.requested_by,
				"issued_on": now_datetime(),
			}
		)
		card.insert(ignore_permissions=True)
		job.key_card = card.name

	elif job.action == READ:
		info = lookup_card(uid) if uid else {}
		result["lookup"] = info
		job.key_card = info.get("key_card")

	elif job.action == ERASE:
		names = frappe.get_all(
			"Room Key Card", {"card_uid": uid, "status": ["in", [ACTIVE, "Checked Out", "Expired"]]}, pluck="name"
		) if uid else []
		for n in names:
			set_card_status(n, "Erased", _("Erased/returned at encoder {0}").format(job.encoder))
		if names:
			job.key_card = names[0]
		result["erased_records"] = names


def normalise_uid(uid):
	if not uid:
		return None
	return str(uid).replace(":", "").replace(" ", "").replace("-", "").upper()


# --------------------------------------------------------------------------- card state


def set_card_status(card_name, status, reason=None):
	frappe.db.set_value(
		"Room Key Card",
		card_name,
		{
			"status": status,
			"revoked_on": now_datetime(),
			"revoked_by": frappe.session.user,
			"revoke_reason": reason,
		},
		update_modified=True,
	)


def deactivate_reservation_cards(reservation, status, reason):
	names = frappe.get_all("Room Key Card", {"reservation": reservation, "status": ACTIVE}, pluck="name")
	for n in names:
		set_card_status(n, status, reason)
	return names


def supersede_room_cards(room, exclude_batch=None, reason=None):
	"""Mark all active guest cards for a room as revoked (lock will reject them after a new-guest card)."""
	filters = {"room": room, "status": ACTIVE, "card_type": "Guest"}
	cards = frappe.get_all("Room Key Card", filters, ["name", "encode_job"])
	for c in cards:
		if exclude_batch and c.encode_job and frappe.db.get_value("RFID Encode Job", c.encode_job, "batch_id") == exclude_batch:
			continue
		set_card_status(c.name, "Revoked", reason)


def lookup_card(uid):
	uid = normalise_uid(uid)
	if not uid:
		return {}
	card = frappe.get_all(
		"Room Key Card",
		filters={"card_uid": uid},
		fields=["name", "status", "card_type", "room", "reservation", "guest", "holder_name", "valid_from", "valid_to"],
		order_by="creation desc",
		limit=1,
	)
	if not card:
		return {"uid": uid, "known": False}
	c = card[0]
	out = {
		"uid": uid,
		"known": True,
		"key_card": c.name,
		"status": c.status,
		"card_type": c.card_type,
		"room": c.room,
		"reservation": c.reservation,
		"guest": c.guest,
		"holder_name": c.holder_name,
		"valid_from": fmt_dt(c.valid_from) if c.valid_from else None,
		"valid_to": fmt_dt(c.valid_to) if c.valid_to else None,
		"is_valid": c.status == ACTIVE and (not c.valid_to or get_datetime(c.valid_to) > now_datetime()),
	}
	if c.reservation:
		out["reservation_status"] = frappe.db.get_value("Hotel Reservation", c.reservation, "status")
	return out
