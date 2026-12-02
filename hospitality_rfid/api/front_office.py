"""Backend for the Front Office console (/front-office).

Reads are aggregated here; state changes call hospitality_core's own methods
(check-in/out, cancel, room move, payments, voids, invoices, group check-in/out)
so business rules stay in one place.
"""

import frappe
from frappe import _
from frappe.utils import add_days, cint, date_diff, flt, getdate, now_datetime, nowdate, nowtime

FRONTDESK_ROLES = {"Hospitality User", "Frontdesk Supervisor", "Hospitality Manager", "System Manager"}
SUPERVISOR_ROLES = {"Frontdesk Supervisor", "Hospitality Manager", "System Manager"}
ACTIVE = ("Reserved", "Checked In")


def _require(roles=FRONTDESK_ROLES):
	if frappe.session.user == "Guest":
		frappe.throw(_("Please log in"), frappe.AuthenticationError)
	if frappe.session.user == "Administrator":
		return
	if not roles & set(frappe.get_roles()):
		frappe.throw(_("You don't have access to the Front Office"), frappe.PermissionError)


def is_supervisor():
	return frappe.session.user == "Administrator" or bool(SUPERVISOR_ROLES & set(frappe.get_roles()))


def _guest_names(guests):
	guests = [g for g in set(guests) if g]
	if not guests:
		return {}
	return dict(frappe.get_all("Guest", {"name": ["in", guests]}, ["name", "full_name"], as_list=True))


# --------------------------------------------------------------------------- bootstrap


@frappe.whitelist()
def bootstrap():
	_require()
	company = frappe.defaults.get_user_default("Company") or frappe.db.get_single_value("Global Defaults", "default_company")
	rfid = frappe.get_cached_doc("RFID Lock Settings")
	return {
		"user": frappe.session.user,
		"full_name": frappe.utils.get_fullname(frappe.session.user),
		"is_supervisor": is_supervisor(),
		"company": company,
		"currency": frappe.db.get_value("Company", company, "default_currency") if company else None,
		"today": nowdate(),
		"receptions": frappe.get_all("Hotel Reception", pluck="name", order_by="name asc"),
		"room_types": frappe.get_all("Hotel Room Type", ["name", "default_rate", "max_adults", "max_children"], order_by="name asc"),
		"rate_plans": frappe.get_all(
			"Room Rate Plan", {"active": 1}, ["name", "room_type", "rate", "valid_from", "valid_to"], order_by="name asc"
		),
		"modes_of_payment": frappe.get_all("Mode of Payment", {"enabled": 1}, pluck="name", order_by="name asc"),
		"rfid_enabled": cint(rfid.enabled),
		"encoders": frappe.get_all("RFID Encoder", {"enabled": 1}, ["name", "status"], order_by="name asc"),
		"room_statuses": ["Available", "Occupied", "Dirty", "Out of Order"],
		"board_rates": _board_rates_by_type(),
		"void_reasons": frappe.get_all("Allowance Reason Code", ["name", "description"], order_by="name asc"),
		"issue_types": (frappe.get_meta("Hotel Maintenance Request").get_field("issue_type").options or "").split("\n"),
	}


def _board_rates_by_type():
	out = {}
	for r in frappe.db.sql(
		"""select parent, board_type, rate from `tabRoom Type Board Rates`
		where parenttype='Hotel Room Type' order by parent asc, idx asc""",
		as_dict=True,
	):
		out.setdefault(r.parent, []).append({"board_type": r.board_type, "rate": r.rate})
	return out


# --------------------------------------------------------------------------- dashboard


@frappe.whitelist()
def dashboard(date=None):
	_require()
	from hospitality_core.hospitality_core.page.front_desk_console.front_desk_console import get_console_data

	date = date or nowdate()
	data = get_console_data(date)
	room_counts = dict(
		frappe.db.sql("select status, count(*) from `tabHotel Room` where is_enabled=1 group by status")
	)
	data["room_counts"] = room_counts
	data["agent_pending"] = frappe.db.count("Agent Booking Request", {"status": "Pending"}) \
		if frappe.db.exists("DocType", "Agent Booking Request") else 0
	data["open_maintenance"] = frappe.db.count("Hotel Maintenance Request", {"status": ["not in", ["Completed", "Cancelled"]]})
	data["balances_due"] = frappe.db.sql(
		"""select f.name as folio, f.room, f.outstanding_balance, r.name as reservation, g.full_name as guest_name, r.departure_date
		from `tabGuest Folio` f
		join `tabHotel Reservation` r on r.folio = f.name and r.status = 'Checked In'
		left join `tabGuest` g on g.name = r.guest
		where f.outstanding_balance > 0
		order by r.departure_date asc, f.outstanding_balance desc limit 15""",
		as_dict=True,
	)
	return data


# --------------------------------------------------------------------------- room rack


@frappe.whitelist()
def room_rack(date=None):
	_require()
	date = getdate(date or nowdate())
	rooms = frappe.get_all(
		"Hotel Room",
		{"is_enabled": 1},
		["name", "room_number", "room_type", "floor", "status"],
		order_by="floor asc, room_number asc",
	)
	res = frappe.db.sql(
		"""select r.name, r.room, r.status, r.guest, r.arrival_date, r.departure_date, r.folio,
			g.full_name as guest_name, f.outstanding_balance
		from `tabHotel Reservation` r
		left join `tabGuest` g on g.name = r.guest
		left join `tabGuest Folio` f on f.name = r.folio
		where r.status in ('Reserved', 'Checked In')
		and r.arrival_date <= %(d)s and r.departure_date >= %(d)s
		order by r.status = 'Checked In' desc, r.arrival_date asc""",
		{"d": date},
		as_dict=True,
	)
	by_room = {}
	for r in res:
		slot = by_room.setdefault(r.room, {})
		if r.status == "Checked In":
			slot.setdefault("current", r)
		elif getdate(r.arrival_date) == date:
			slot.setdefault("arrival", r)
	for room in rooms:
		slot = by_room.get(room.name, {})
		room["current"] = slot.get("current")
		room["arrival"] = slot.get("arrival")
		cur = room["current"]
		room["due_out"] = bool(cur and getdate(cur.departure_date) == date)
	return rooms


# --------------------------------------------------------------------------- reservations


@frappe.whitelist()
def list_reservations(view="all", status=None, search=None, date_from=None, date_to=None, date=None, start=0, page_length=50):
	_require()
	date = date or nowdate()
	filters = []
	if view == "arrivals":
		filters += [["arrival_date", "=", date], ["status", "in", ["Reserved", "Checked In"]]]
	elif view == "departures":
		filters += [["departure_date", "=", date], ["status", "in", ["Checked In", "Checked Out"]]]
	elif view == "inhouse":
		filters += [["status", "=", "Checked In"]]
	else:
		if status:
			filters.append(["status", "=", status])
		if date_from:
			filters.append(["departure_date", ">=", date_from])
		if date_to:
			filters.append(["arrival_date", "<=", date_to])

	or_filters = None
	if search:
		like = f"%{search}%"
		guests = frappe.get_all("Guest", {"full_name": ["like", like]}, pluck="name", limit=200)
		or_filters = [["name", "like", like], ["room", "like", like]]
		if guests:
			or_filters.append(["guest", "in", guests])

	rows = frappe.get_list(
		"Hotel Reservation",
		filters=filters,
		or_filters=or_filters,
		fields=["name", "guest", "room", "room_type", "board_type", "status", "arrival_date", "departure_date", "folio",
			"is_company_guest", "company", "group_booking", "hotel_reception"],
		order_by="arrival_date desc, modified desc" if view == "all" else "room asc",
		start=cint(start),
		page_length=cint(page_length) or 50,
	)
	names = _guest_names([r.guest for r in rows])
	balances = dict(
		frappe.get_all("Guest Folio", {"name": ["in", [r.folio for r in rows if r.folio] or ["-"]]},
			["name", "outstanding_balance"], as_list=True)
	)
	for r in rows:
		r["guest_name"] = names.get(r.guest, r.guest)
		r["nights"] = date_diff(r.departure_date, r.arrival_date)
		r["balance"] = flt(balances.get(r.folio))
	return rows


@frappe.whitelist()
def get_reservation(name):
	_require()
	doc = frappe.get_doc("Hotel Reservation", name)
	doc.check_permission("read")
	out = doc.as_dict()
	g = frappe.db.get_value("Guest", doc.guest, ["full_name", "mobile_no", "email_id", "guest_type", "identification_type", "identification_no"], as_dict=True) or {}
	out["guest_info"] = g
	out["nights"] = date_diff(doc.departure_date, doc.arrival_date)
	out["folio_info"] = _folio(doc.folio) if doc.folio else None
	from hospitality_rfid.pricing import board_options, get_room_rate

	out["rate"] = get_room_rate(room=doc.room, rate_plan=doc.rate_plan, room_type=doc.room_type, arrival_date=str(doc.arrival_date),
		discount_type=doc.discount_type, discount_value=doc.discount_value, is_complimentary=doc.is_complimentary,
		board_type=doc.get("board_type"))
	out["board_options"] = board_options(doc.room_type)
	out["key_cards"] = frappe.get_all(
		"Room Key Card",
		{"reservation": name},
		["name", "card_uid", "status", "room", "valid_to", "revoke_reason"],
		order_by="creation desc",
	)
	return out


@frappe.whitelist()
def create_reservation(data):
	"""data: guest | new_guest{full_name, mobile_no, email_id, identification_type, identification_no},
	room_type, room, arrival_date, departure_date, rate_plan, hotel_reception, discount_type, discount_value,
	is_company_guest, company, check_in_now"""
	_require()
	data = frappe.parse_json(data)
	guest = data.get("guest")
	if not guest and data.get("new_guest"):
		guest = save_guest(data["new_guest"])["name"]
	if not guest:
		frappe.throw(_("Select or create a guest"))

	reception = data.get("hotel_reception") or (frappe.get_all("Hotel Reception", pluck="name", limit=1) or [None])[0]
	doc = frappe.get_doc(
		{
			"doctype": "Hotel Reservation",
			"hotel_reception": reception,
			"guest": guest,
			"room_type": data.get("room_type"),
			"room": data.get("room"),
			"status": "Reserved",
			"arrival_date": data.get("arrival_date"),
			"departure_date": data.get("departure_date"),
			"rate_plan": data.get("rate_plan") or None,
			"board_type": data.get("board_type") or None,
			"discount_type": data.get("discount_type") or None,
			"discount_value": flt(data.get("discount_value")),
			"is_complimentary": cint(data.get("is_complimentary")),
			"is_company_guest": cint(data.get("is_company_guest")),
			"company": data.get("company") or None,
			"arriving_from": data.get("arriving_from"),
			"allow_pos_posting": 1,
		}
	)
	doc.insert()
	result = {"name": doc.name}
	if cint(data.get("check_in_now")):
		from hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation import check_in_guest

		check_in_guest(doc.name)
		result["checked_in"] = True
	return result


@frappe.whitelist()
def change_stay(name, departure_date, arrival_date=None, board_type=None):
	"""Extend / shorten a stay or change its board (normal save so core validation,
	board validation and the RFID doc_event run). Board changes apply from the next night."""
	_require()
	doc = frappe.get_doc("Hotel Reservation", name)
	if doc.status not in ACTIVE:
		frappe.throw(_("Only Reserved or Checked In stays can be changed"))
	doc.departure_date = departure_date
	if arrival_date and doc.status == "Reserved":
		doc.arrival_date = arrival_date
	if board_type is not None:
		doc.board_type = board_type or None
	doc.save()
	return {"departure_date": str(doc.departure_date), "nights": date_diff(doc.departure_date, doc.arrival_date)}


@frappe.whitelist()
def available_rooms(arrival_date, departure_date, room_type=None, ignore_reservation=None):
	_require()
	return free_rooms(arrival_date, departure_date, room_type, ignore_reservation)


def free_rooms(arrival_date, departure_date, room_type=None, ignore_reservation=None):
	filters = {"is_enabled": 1, "status": ["!=", "Out of Order"]}
	if room_type:
		filters["room_type"] = room_type
	rooms = frappe.get_all("Hotel Room", filters, ["name", "room_type", "floor", "status"], order_by="room_number asc")
	busy = set(
		frappe.db.sql_list(
			"""select room from `tabHotel Reservation`
			where status in ('Reserved','Checked In') and arrival_date < %(dep)s and departure_date > %(arr)s
			and name != %(ign)s""",
			{"arr": arrival_date, "dep": departure_date, "ign": ignore_reservation or ""},
		)
	)
	return [r for r in rooms if r.name not in busy]


@frappe.whitelist()
def quote(room_type=None, room=None, rate_plan=None, arrival_date=None, departure_date=None, discount_type=None,
		discount_value=None, board_type=None):
	_require()
	from hospitality_rfid.pricing import get_room_rate

	r = get_room_rate(room=room, rate_plan=rate_plan, room_type=room_type, arrival_date=arrival_date,
		discount_type=discount_type, discount_value=discount_value, board_type=board_type)
	nights = max(date_diff(departure_date, arrival_date), 0) if arrival_date and departure_date else 0
	r["nights"] = nights
	r["total"] = flt(r.get("final_rate")) * nights
	return r


# --------------------------------------------------------------------------- folios


def _folio(name):
	f = frappe.get_doc("Guest Folio", name)
	return {
		"name": f.name,
		"status": f.status,
		"is_company_master": f.is_company_master,
		"guest": f.guest,
		"room": f.room,
		"company": f.company,
		"total_charges": f.total_charges,
		"total_payments": f.total_payments,
		"total_discounts": f.total_discounts,
		"outstanding_balance": f.outstanding_balance,
		"excess_payment": f.excess_payment,
		"invoices": frappe.get_all(
			"Sales Invoice", {"guest_folio": f.name, "docstatus": ["<", 2]},
			["name", "status", "grand_total", "outstanding_amount"], order_by="creation asc",
		),
		"transactions": [
			{
				"name": t.name,
				"posting_date": str(t.posting_date or ""),
				"item": t.item,
				"description": t.description,
				"qty": t.qty,
				"amount": t.amount,
				"bill_to": t.bill_to,
				"is_void": t.is_void,
				"void_reason": t.void_reason,
				"is_invoiced": t.is_invoiced,
				"reference_doctype": t.reference_doctype,
				"reference_name": t.reference_name,
			}
			for t in sorted(f.transactions, key=lambda t: (str(t.posting_date or ""), t.idx))
		],
	}


@frappe.whitelist()
def get_folio(name):
	_require()
	frappe.has_permission("Guest Folio", "read", name, throw=True)
	return _folio(name)


@frappe.whitelist()
def list_folios(status="Open", search=None):
	_require()
	filters = {"status": status} if status else {}
	or_filters = None
	if search:
		like = f"%{search}%"
		or_filters = [["name", "like", like], ["room", "like", like], ["guest", "like", like], ["company", "like", like]]
	rows = frappe.get_list(
		"Guest Folio",
		filters=filters,
		or_filters=or_filters,
		fields=["name", "guest", "company", "room", "status", "reservation", "is_company_master",
			"total_charges", "total_payments", "outstanding_balance"],
		order_by="modified desc",
		page_length=100,
	)
	names = _guest_names([r.guest for r in rows])
	for r in rows:
		r["guest_name"] = names.get(r.guest, r.guest)
	return rows


@frappe.whitelist()
def post_charge(folio, item, amount, qty=1, description=None, bill_to="Guest"):
	"""Manual charge to a folio - same mechanics as hospitality_core's room-charge posting."""
	_require()
	frappe.has_permission("Guest Folio", "write", folio, throw=True)
	status = frappe.db.get_value("Guest Folio", folio, "status")
	if status != "Open":
		frappe.throw(_("Charges can only be posted to an Open folio (this one is {0})").format(status))
	amount = flt(amount)
	if amount <= 0:
		frappe.throw(_("Amount must be greater than zero"))
	txn = frappe.get_doc(
		{
			"doctype": "Folio Transaction",
			"parent": folio,
			"parenttype": "Guest Folio",
			"parentfield": "transactions",
			"posting_date": nowdate(),
			"posting_time": nowtime(),
			"item": item,
			"description": description or frappe.db.get_value("Item", item, "item_name"),
			"qty": flt(qty) or 1,
			"amount": amount,
			"bill_to": bill_to or "Guest",
			"posted_by": frappe.session.user,
		}
	).insert()
	# hospitality_core hooks Folio Transaction "after_save", which Frappe never fires;
	# like its own room-charge posting, recalculate the folio explicitly.
	from hospitality_core.hospitality_core.api.folio import sync_folio_balance

	sync_folio_balance(frappe.get_doc("Guest Folio", folio))
	return txn.name


@frappe.whitelist()
def search_items(txt=""):
	_require()
	return frappe.get_all(
		"Item",
		filters={"disabled": 0, "is_sales_item": 1},
		or_filters=[["item_code", "like", f"%{txt}%"], ["item_name", "like", f"%{txt}%"]],
		fields=["item_code", "item_name", "standard_rate"],
		limit=20,
	)


# --------------------------------------------------------------------------- guests


@frappe.whitelist()
def search_guests(txt="", limit=20):
	_require()
	like = f"%{txt}%"
	return frappe.get_list(
		"Guest",
		or_filters=[["full_name", "like", like], ["mobile_no", "like", like], ["email_id", "like", like], ["identification_no", "like", like]],
		fields=["name", "full_name", "mobile_no", "email_id", "guest_type", "identification_no"],
		order_by="modified desc",
		page_length=cint(limit) or 20,
	)


@frappe.whitelist()
def get_guest(name):
	_require()
	doc = frappe.get_doc("Guest", name)
	doc.check_permission("read")
	stays = frappe.get_all(
		"Hotel Reservation",
		{"guest": name},
		["name", "room", "room_type", "status", "arrival_date", "departure_date", "folio"],
		order_by="arrival_date desc",
		limit=50,
	)
	spend = frappe.db.sql(
		"""select coalesce(sum(total_charges),0) from `tabGuest Folio` where guest=%s and status!='Cancelled'""", name
	)[0][0]
	return {"guest": doc.as_dict(), "stays": stays, "total_spend": spend}


@frappe.whitelist()
def save_guest(data):
	_require()
	data = frappe.parse_json(data)
	fields = ("full_name", "guest_type", "mobile_no", "email_id", "identification_type", "identification_no", "address", "customer")
	if data.get("name") and frappe.db.exists("Guest", data["name"]):
		doc = frappe.get_doc("Guest", data["name"])
	else:
		if not (data.get("full_name") or "").strip():
			frappe.throw(_("Guest name is required"))
		existing = frappe.db.exists("Guest", data["full_name"].strip())
		if existing:
			frappe.throw(_("A guest named {0} already exists - select them instead").format(data["full_name"]))
		doc = frappe.new_doc("Guest")
		doc.guest_type = "Regular"
	for f in fields:
		if f in data and data[f] is not None:
			doc.set(f, data[f])
	doc.save()
	return {"name": doc.name, "full_name": doc.full_name}


# --------------------------------------------------------------------------- housekeeping / maintenance / lost & found


@frappe.whitelist()
def maintenance_list(status=None):
	_require()
	filters = {"status": status} if status else {"status": ["not in", ["Completed", "Cancelled"]]}
	return frappe.get_list(
		"Hotel Maintenance Request",
		filters=filters,
		fields=["name", "room", "issue_type", "status", "reported_by", "description", "creation"],
		order_by="creation desc",
		page_length=200,
	)


@frappe.whitelist()
def maintenance_save(room, issue_type, description=None, name=None, status=None, resolution_notes=None, set_out_of_order=0):
	_require()
	doc = frappe.get_doc("Hotel Maintenance Request", name) if name else frappe.new_doc("Hotel Maintenance Request")
	if not name:
		doc.update({"room": room, "issue_type": issue_type, "description": description, "reported_by": frappe.session.user})
		doc.status = doc.status or "Reported"
	if status:
		doc.status = status
	if resolution_notes:
		doc.resolution_notes = resolution_notes
	doc.save()
	if cint(set_out_of_order) and not frappe.db.exists("Hotel Reservation", {"room": room, "status": "Checked In"}):
		frappe.db.set_value("Hotel Room", room, "status", "Out of Order")
	return doc.name


@frappe.whitelist()
def lost_found_list(status=None):
	_require()
	filters = {"status": status} if status else {}
	return frappe.get_list(
		"Lost and Found Item",
		filters=filters,
		fields=["name", "item_name", "found_location", "found_date", "status", "finder", "claimant_info", "claimed_date"],
		order_by="creation desc",
		page_length=200,
	)


@frappe.whitelist()
def lost_found_save(item_name=None, found_location=None, finder=None, name=None, claimant_info=None, status=None):
	_require()
	if name:
		doc = frappe.get_doc("Lost and Found Item", name)
		if status:
			doc.status = status
		if claimant_info:
			doc.claimant_info = claimant_info
		if status == "Claimed" and not doc.claimed_date:
			doc.claimed_date = nowdate()
	else:
		doc = frappe.get_doc(
			{"doctype": "Lost and Found Item", "item_name": item_name, "found_location": found_location or None,
			 "finder": finder, "found_date": nowdate(), "status": "Found"}
		)
	doc.save()
	return doc.name


# --------------------------------------------------------------------------- groups


@frappe.whitelist()
def group_list():
	_require()
	rows = frappe.get_list(
		"Hotel Group Booking",
		fields=["name", "group_name", "master_payer", "status", "arrival_date", "departure_date", "master_folio"],
		order_by="arrival_date desc",
		page_length=100,
	)
	for r in rows:
		r["rooms"] = frappe.db.count("Hotel Group Booking Room", {"parent": r.name})
		r["reservations"] = frappe.db.count("Hotel Reservation", {"group_booking": r.name, "status": ["!=", "Cancelled"]})
	return rows


# --------------------------------------------------------------------------- global search


@frappe.whitelist()
def global_search(txt):
	_require()
	txt = (txt or "").strip()
	if len(txt) < 2:
		return []
	like = f"%{txt}%"
	out = []
	for r in frappe.get_list("Hotel Room", filters={"name": ["like", like]}, fields=["name", "status", "room_type"], page_length=5):
		out.append({"type": "room", "name": r.name, "label": _("Room {0}").format(r.name), "sub": f"{r.room_type} · {r.status}"})
	for g in search_guests(txt, 6):
		out.append({"type": "guest", "name": g.name, "label": g.full_name, "sub": g.mobile_no or g.email_id or ""})
	for r in frappe.get_list("Hotel Reservation", filters={"name": ["like", like]}, fields=["name", "status", "room"], page_length=5):
		out.append({"type": "reservation", "name": r.name, "label": r.name, "sub": f"{r.status} · {_('Room')} {r.room}"})
	return out


# --------------------------------------------------------------------------- payments


def _company():
	company = frappe.defaults.get_user_default("Company") or frappe.db.get_single_value("Global Defaults", "default_company")
	if not company:
		frappe.throw(_("Set a default Company (Global Defaults) before taking payments."))
	return company


ACCOUNTING_FIELDS = (
	("receivable_account", "Receivable Account"),
	("income_suspense_account", "Income Suspense Account"),
	("income_account", "Income Account"),
	("cost_center", "Cost Center"),
	("consumption_tax_account", "Consumption Tax Account"),
	("vat_account", "VAT Account"),
	("service_charge_account", "Service Charge Account"),
)


def _check_accounting_settings():
	"""hospitality_core posts GL entries from these on payment; an empty one only surfaces
	as ERPNext's bare "Account is required". Say which one instead."""
	s = frappe.get_single("Hospitality Accounting Settings")
	missing = [label for field, label in ACCOUNTING_FIELDS if not s.get(field)]
	if missing:
		frappe.throw(
			_("Payments can't be posted yet. In <b>Hospitality Accounting Settings</b> set: {0}. "
			  "<a href='/app/hospitality-accounting-settings' target='_blank'>Open settings</a>").format(", ".join(missing)),
			title=_("Accounting setup incomplete"),
		)


@frappe.whitelist()
def take_payment(folio, amount, mode_of_payment, hotel_reception, reference_no=None):
	"""Same flow as hospitality_core.api.payment_bridge.create_folio_payment, but with the
	company taken from the site defaults instead of the hardcoded "Edo Heritage Hotel".
	The core's Payment Entry on_submit hook (process_payment_entry) still posts the folio credit."""
	_require()
	amount = flt(amount)
	if amount <= 0:
		frappe.throw(_("Amount must be greater than zero."))
	company = _company()
	_check_accounting_settings()
	f = frappe.get_doc("Guest Folio", folio)
	if f.status not in ("Open", "Closed"):
		frappe.throw(_("Cannot record payment for a folio with status: {0}").format(f.status))

	customer, display = f.company, f.company or f.guest
	if not customer and f.guest:
		customer, full_name = frappe.db.get_value("Guest", f.guest, ["customer", "full_name"])
		display = full_name or f.guest
		if not customer:
			cust = frappe.get_doc({"doctype": "Customer", "customer_name": display, "customer_type": "Individual"})
			cust.insert(ignore_permissions=True)
			frappe.db.set_value("Guest", f.guest, "customer", cust.name)
			customer = cust.name
	if not customer:
		frappe.throw(_("No customer could be resolved for Folio {0}.").format(folio))

	paid_to = frappe.db.get_value("Mode of Payment Account", {"parent": mode_of_payment, "company": company}, "default_account")
	if not paid_to:
		frappe.throw(
			_("Mode of Payment {0} has no default account for {1}. Set it on the Mode of Payment.").format(mode_of_payment, company)
		)
	paid_from = frappe.db.get_value("Company", company, "default_receivable_account")
	if not paid_from:
		frappe.throw(_("Company {0} has no Default Receivable Account.").format(company))

	poster = frappe.utils.get_fullname(frappe.session.user)
	pe = frappe.get_doc(
		{
			"doctype": "Payment Entry",
			"company": company,
			"payment_type": "Receive",
			"posting_date": nowdate(),
			"party_type": "Customer",
			"party": customer,
			"party_name": display,
			"paid_from": paid_from,
			"paid_to": paid_to,
			"paid_amount": amount,
			"received_amount": amount,
			"source_exchange_rate": 1,
			"target_exchange_rate": 1,
			"mode_of_payment": mode_of_payment,
			"hotel_reception": hotel_reception,
			"reference_no": folio,
			"reference_date": nowdate(),
			"room_number": f.room,
			"cashier": frappe.session.user,
			"remarks": f"Payment by {poster} — {display} | Room: {f.room} | Reception: {hotel_reception} | Folio: {folio}"
			+ (f" | Ref: {reference_no}" if reference_no else ""),
		}
	)
	# Front-desk cashiers post folio receipts without needing Accounts roles (ERPNext checks
	# Account read access inside Payment Entry). Access is already limited by _require();
	# the real user is kept in `cashier` and the remarks.
	cashier = frappe.session.user
	try:
		frappe.set_user("Administrator")
		pe.insert(ignore_permissions=True)
		pe.submit()
	finally:
		frappe.set_user(cashier)
	return pe.name
