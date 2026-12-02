"""Public booking engine (/book): no login. Guests (or anyone using an agent's link
/book?agent=CODE) check availability and send a booking request; the front desk confirms it
in the Front Office console (Booking Requests), exactly like agent requests.

Safety: guest endpoints only expose room types, free-room counts and prices; requests are
rate-limited per IP, have a honeypot field, and never create reservations directly."""

import frappe
from frappe import _
from frappe.rate_limiter import rate_limit
from frappe.utils import add_days, cint, date_diff, flt, getdate, nowdate, validate_email_address

from hospitality_rfid.api.front_office import free_rooms
from hospitality_rfid.pricing import board_options, get_room_rate


def settings():
	return frappe.get_cached_doc("Online Booking Settings")


def _hotel():
	company = frappe.db.get_single_value("Global Defaults", "default_company")
	app_name = frappe.db.get_single_value("Website Settings", "app_name")
	name = app_name if app_name not in (None, "", "Frappe", "ERPNext") else (company or "Hotel")
	currency = frappe.db.get_value("Company", company, "default_currency") if company else None
	return name, currency


# --------------------------------------------------------------------------- shared availability


def check_dates(arrival_date, departure_date, max_nights=60, max_advance_days=365):
	a, d = getdate(arrival_date), getdate(departure_date)
	if a < getdate(nowdate()):
		frappe.throw(_("Arrival can't be in the past."))
	if d <= a:
		frappe.throw(_("Departure must be after arrival."))
	if date_diff(d, a) > cint(max_nights):
		frappe.throw(_("Online bookings are limited to {0} nights. Please contact us for longer stays.").format(max_nights))
	if date_diff(a, nowdate()) > cint(max_advance_days):
		frappe.throw(_("Bookings open {0} days ahead.").format(max_advance_days))
	return a, d


def availability(a, d, adults=1, children=0, commission_percent=None, show_prices=True):
	nights = date_diff(d, a)
	by_type = {}
	for r in free_rooms(str(a), str(d)):
		by_type[r.room_type] = by_type.get(r.room_type, 0) + 1
	out = []
	for rt in frappe.get_all("Hotel Room Type", ["name", "max_adults", "max_children", "description", "default_rate"], order_by="default_rate asc"):
		if not by_type.get(rt.name):
			continue
		if cint(adults) > cint(rt.max_adults or 99) or cint(children) > cint(rt.max_children or 99):
			continue
		options = []
		for b in board_options(rt.name) or [{"board_type": None}]:
			rate = flt(get_room_rate(room_type=rt.name, arrival_date=str(a), board_type=b.get("board_type")).get("final_rate"))
			opt = {"board_type": b.get("board_type")}
			if show_prices:
				opt.update({"nightly_rate": rate, "total": rate * nights})
			if commission_percent is not None:
				opt["commission"] = rate * nights * flt(commission_percent) / 100
			options.append(opt)
		out.append({
			"room_type": rt.name, "description": rt.description, "max_adults": rt.max_adults, "max_children": rt.max_children,
			"available": min(by_type[rt.name], 5),  # don't reveal exact inventory beyond "5+"
			"options": options,
		})
	return {"nights": nights, "room_types": out}


def make_request(data, source, agent=None, commission_percent=0, ip=None):
	a, d = getdate(data.get("arrival_date")), getdate(data.get("departure_date"))
	room_type = data.get("room_type")
	if not room_type or not frappe.db.exists("Hotel Room Type", room_type):
		frappe.throw(_("Choose a room type."))
	boards = [b.board_type for b in board_options(room_type)]
	board = data.get("board_type") or None
	if boards and board not in boards:
		frappe.throw(_("Choose a meal plan for {0}.").format(room_type))
	if not boards:
		board = None
	if not (data.get("guest_name") or "").strip():
		frappe.throw(_("Guest name is required."))
	if not free_rooms(str(a), str(d), room_type):
		frappe.throw(_("Sorry, {0} is no longer available for those dates.").format(room_type))
	rate = flt(get_room_rate(room_type=room_type, arrival_date=str(a), board_type=board).get("final_rate"))
	req = frappe.get_doc({
		"doctype": "Agent Booking Request",
		"booking_agent": agent,
		"source": source,
		"status": "Pending",
		"agent_reference": (data.get("agent_reference") or "")[:140],
		"room_type": room_type,
		"board_type": board,
		"arrival_date": a,
		"departure_date": d,
		"adults": max(1, cint(data.get("adults")) or 1),
		"children": max(0, cint(data.get("children"))),
		"nightly_rate": rate,
		"total_amount": rate * date_diff(d, a),
		"commission_percent": flt(commission_percent),
		"guest_name": data["guest_name"].strip()[:140],
		"guest_phone": (data.get("guest_phone") or "").strip()[:40],
		"guest_email": (data.get("guest_email") or "").strip()[:140],
		"identification_type": data.get("identification_type") if data.get("identification_type") in ("National ID", "Passport", "Driver License") else None,
		"identification_no": (data.get("identification_no") or "")[:60],
		"special_requests": (data.get("special_requests") or "")[:1000],
		"guest_ip": ip,
	})
	req.insert(ignore_permissions=True)
	notify_new_request(req)
	return req


# --------------------------------------------------------------------------- emails


def _send(recipients, subject, message):
	recipients = [r for r in recipients if r]
	if not recipients:
		return
	try:
		frappe.sendmail(recipients=recipients, subject=subject, message=message, delayed=True)
	except Exception:
		frappe.log_error(title="Booking email failed", message=frappe.get_traceback())


def notify_new_request(req):
	hotel, _cur = _hotel()
	s = settings()
	stay = f"{req.room_type}{' · ' + req.board_type if req.board_type else ''}, {req.arrival_date} → {req.departure_date}"
	_send([s.notify_email], f"New booking request {req.name}: {req.guest_name}",
		f"<p>{frappe.utils.escape_html(req.source)} request <b>{req.name}</b></p><p>{frappe.utils.escape_html(req.guest_name)} · {frappe.utils.escape_html(stay)}</p>"
		f"<p>Confirm it in the Front Office → Booking Requests.</p>")
	if req.source != "Agent Portal" and cint(s.send_guest_emails) and req.guest_email:
		_send([req.guest_email], f"{hotel}: we received your booking request {req.name}",
			f"<p>Dear {frappe.utils.escape_html(req.guest_name)},</p><p>Thank you for your request for {frappe.utils.escape_html(stay)}. "
			f"We'll confirm it shortly. Your reference is <b>{req.name}</b>.</p><p>{frappe.utils.escape_html(hotel)}</p>")
	try:
		frappe.publish_realtime("agent_booking_request", {"name": req.name}, after_commit=True)
	except Exception:
		pass


def notify_decision(req, approved, reservation=None, reason=None):
	"""Called by the console when a request is confirmed or declined."""
	hotel, _cur = _hotel()
	s = settings()
	stay = f"{req.room_type}, {req.arrival_date} → {req.departure_date}"
	if approved:
		subj = f"{hotel}: booking confirmed – {req.guest_name}"
		body = f"<p>The booking for {frappe.utils.escape_html(req.guest_name)} ({frappe.utils.escape_html(stay)}) is confirmed. Hotel reference: <b>{reservation}</b>.</p>"
	else:
		subj = f"{hotel}: booking request declined – {req.guest_name}"
		body = f"<p>Sorry, we can't confirm the request for {frappe.utils.escape_html(req.guest_name)} ({frappe.utils.escape_html(stay)}).</p><p>{frappe.utils.escape_html(reason or '')}</p>"
	if req.booking_agent:
		_send([frappe.db.get_value("Booking Agent", req.booking_agent, "email")], subj, body)
	if req.source != "Agent Portal" and cint(s.send_guest_emails) and req.guest_email:
		_send([req.guest_email], subj, body)


# --------------------------------------------------------------------------- guest endpoints


def _active_agent(code):
	if not code or not cint(settings().allow_agent_links):
		return None
	return frappe.db.get_value("Booking Agent", {"name": str(code).strip().upper(), "status": "Active"},
		["name", "agent_name", "commission_percent"], as_dict=True)


@frappe.whitelist(allow_guest=True)
def get_config(agent=None):
	s = settings()
	if not cint(s.enabled):
		return {"enabled": 0}
	hotel, currency = _hotel()
	ag = _active_agent(agent)
	return {
		"enabled": 1, "hotel": hotel, "currency": currency, "today": nowdate(),
		"title": s.page_title, "intro": s.intro_text, "terms": s.terms,
		"require_email": cint(s.require_email), "require_phone": cint(s.require_phone), "show_prices": cint(s.show_prices),
		"max_nights": cint(s.max_nights), "last_date": str(add_days(nowdate(), cint(s.max_advance_days))),
		"agent": {"code": ag.name, "name": ag.agent_name} if ag else None,
	}


@frappe.whitelist(allow_guest=True, methods=["POST"])
@rate_limit(limit=60, seconds=600)
def search(arrival_date, departure_date, adults=1, children=0):
	s = settings()
	if not cint(s.enabled):
		frappe.throw(_("Online booking is closed."))
	a, d = check_dates(arrival_date, departure_date, s.max_nights, s.max_advance_days)
	return availability(a, d, adults, children, show_prices=cint(s.show_prices))


@frappe.whitelist(allow_guest=True, methods=["POST"])
@rate_limit(limit=8, seconds=3600)
def submit(data, agent=None):
	s = settings()
	if not cint(s.enabled):
		frappe.throw(_("Online booking is closed."))
	data = frappe.parse_json(data)
	if data.get("website"):  # honeypot: hidden field only bots fill in
		return {"name": "OK"}
	check_dates(data.get("arrival_date"), data.get("departure_date"), s.max_nights, s.max_advance_days)
	email = (data.get("guest_email") or "").strip()
	phone = (data.get("guest_phone") or "").strip()
	if cint(s.require_email) and not email:
		frappe.throw(_("Email is required."))
	if email and not validate_email_address(email):
		frappe.throw(_("Enter a valid email address."))
	if cint(s.require_phone) and len("".join(c for c in phone if c.isdigit())) < 7:
		frappe.throw(_("Enter a valid phone number."))
	ag = _active_agent(agent)
	req = make_request(
		data, "Agent Link" if ag else "Website", agent=ag.name if ag else None,
		commission_percent=ag.commission_percent if ag else 0, ip=frappe.local.request_ip,
	)
	return {"name": req.name, "total": req.total_amount if cint(s.show_prices) else None}


@frappe.whitelist(allow_guest=True, methods=["POST"])
@rate_limit(limit=20, seconds=3600)
def lookup(reference, email):
	"""Guests check their request status with reference + email."""
	row = frappe.db.get_value("Agent Booking Request", {"name": (reference or "").strip().upper(), "guest_email": (email or "").strip()},
		["name", "status", "room_type", "board_type", "arrival_date", "departure_date", "decline_reason", "reservation"], as_dict=True)
	if not row:
		frappe.throw(_("No booking found for that reference and email."))
	return {k: (str(v) if v is not None else None) for k, v in row.items()}


# --------------------------------------------------------------------------- embedding


def after_request(response=None, request=None):
	"""Let the allowed websites show /book in an iframe. CSP frame-ancestors overrides the
	X-Frame-Options: SAMEORIGIN that bench's nginx config adds."""
	try:
		path = (request.path if request else frappe.request.path) or ""
		if not (path == "/book" or path.startswith("/book/") or path.startswith("/api/method/hospitality_rfid.api.online_booking.")):
			return
		domains = [d for d in (frappe.db.get_single_value("Online Booking Settings", "allowed_domains") or "").splitlines() if d.strip()]
		response.headers["Content-Security-Policy"] = "frame-ancestors 'self' " + " ".join(domains)
		if domains and "X-Frame-Options" in response.headers:
			del response.headers["X-Frame-Options"]
	except Exception:
		pass
