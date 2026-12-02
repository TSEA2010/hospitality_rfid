"""Front Office console - invoices, group bookings, company accounts, payments & refunds,
night audit / end of day, reports, booking agents. Business rules stay in hospitality_core
or ERPNext; this module reads and calls them."""

import frappe
from frappe import _
from frappe.utils import add_days, cint, date_diff, flt, getdate, nowdate, random_string

from hospitality_rfid.api.front_office import FRONTDESK_ROLES, SUPERVISOR_ROLES, _company, _require, free_rooms


class _as_admin:
	"""Run a block as Administrator (ERPNext checks Account/Invoice permissions deep inside),
	after the caller's own role has been checked."""

	def __enter__(self):
		self.user = frappe.session.user
		frappe.set_user("Administrator")

	def __exit__(self, *exc):
		frappe.set_user(self.user)


# =========================================================================== invoices


@frappe.whitelist()
def invoices(status=None, search=None, from_date=None, to_date=None, limit=200):
	_require()
	filters = [["guest_folio", "is", "set"], ["docstatus", "<", 2]]
	if status == "Draft":
		filters.append(["docstatus", "=", 0])
	elif status == "Unpaid":
		filters += [["docstatus", "=", 1], ["outstanding_amount", ">", 0]]
	elif status == "Paid":
		filters += [["docstatus", "=", 1], ["outstanding_amount", "<=", 0]]
	if from_date:
		filters.append(["posting_date", ">=", from_date])
	if to_date:
		filters.append(["posting_date", "<=", to_date])
	or_filters = None
	if search:
		like = f"%{search}%"
		or_filters = [["name", "like", like], ["customer_name", "like", like], ["guest_folio", "like", like]]
	return frappe.get_all(
		"Sales Invoice", filters=filters, or_filters=or_filters,
		fields=["name", "customer", "customer_name", "posting_date", "grand_total", "outstanding_amount", "status", "docstatus", "guest_folio"],
		order_by="posting_date desc, creation desc", limit=cint(limit) or 200,
	)


@frappe.whitelist()
def get_invoice(name):
	_require()
	si = frappe.get_doc("Sales Invoice", name)
	if not si.get("guest_folio"):
		frappe.throw(_("{0} is not a hotel folio invoice.").format(name))
	payments = frappe.db.sql(
		"""select per.parent as payment_entry, per.allocated_amount, pe.posting_date, pe.mode_of_payment
		from `tabPayment Entry Reference` per join `tabPayment Entry` pe on pe.name = per.parent
		where per.reference_doctype='Sales Invoice' and per.reference_name=%s and pe.docstatus=1""",
		name, as_dict=True,
	)
	reservation = frappe.db.get_value("Guest Folio", si.guest_folio, "reservation")
	return {
		"name": si.name, "docstatus": si.docstatus, "status": si.status, "customer": si.customer, "customer_name": si.customer_name,
		"posting_date": str(si.posting_date), "due_date": str(si.due_date or ""), "guest_folio": si.guest_folio, "reservation": reservation,
		"items": [{"item_code": i.item_code, "description": i.description, "qty": i.qty, "rate": i.rate, "amount": i.amount} for i in si.items],
		"taxes": [{"description": t.description, "amount": t.tax_amount} for t in si.taxes],
		"advances": [{"reference": a.reference_name, "allocated": a.allocated_amount} for a in si.advances if flt(a.allocated_amount)],
		"payments": payments,
		"net_total": si.net_total, "discount_amount": si.discount_amount, "total_taxes": si.total_taxes_and_charges,
		"grand_total": si.grand_total, "total_advance": si.total_advance, "outstanding_amount": si.outstanding_amount,
		"etims": {"sent": si.get("sent_to_etims"), "prevent": si.get("prevent_etims_submission")},
	}


@frappe.whitelist()
def submit_invoice(name):
	_require(SUPERVISOR_ROLES)
	si = frappe.get_doc("Sales Invoice", name)
	if si.docstatus != 0 or not si.get("guest_folio"):
		frappe.throw(_("Only draft folio invoices can be submitted here."))
	from hospitality_rfid.billing import build_invoices

	with _as_admin():
		build_invoices(si.guest_folio)  # refresh lines + advances first
		si = frappe.get_doc("Sales Invoice", name)
		si.submit()
	return si.name


# =========================================================================== group bookings


@frappe.whitelist()
def get_group(name):
	_require()
	g = frappe.get_doc("Hotel Group Booking", name)
	res = frappe.get_all(
		"Hotel Reservation", {"group_booking": name},
		["name", "guest", "room", "room_type", "board_type", "status", "arrival_date", "departure_date", "folio"],
		order_by="room asc",
	)
	return {"group": g.as_dict(), "reservations": res}


@frappe.whitelist()
def save_group(data):
	"""Create/update a group. Confirming it makes hospitality_core create the master folio and
	one reservation per room (each picks up the group's board)."""
	_require()
	data = frappe.parse_json(data)
	g = frappe.get_doc("Hotel Group Booking", data["name"]) if data.get("name") else frappe.new_doc("Hotel Group Booking")
	if g.get("master_folio") and data.get("rooms") is not None and not g.is_new():
		existing = {r.room for r in g.rooms}
		wanted = {r.get("room") for r in data["rooms"]}
		if existing != wanted:
			frappe.throw(_("Rooms can't be changed after the group is confirmed. Book extra rooms as separate reservations linked to the group."))
	for f in ("group_name", "master_payer", "discount_type", "discount_value", "arrival_date", "departure_date", "status", "board_type"):
		if f in data:
			g.set(f, data[f] or None if f not in ("discount_value",) else flt(data[f]))
	if data.get("rooms") is not None and not g.get("master_folio"):
		g.set("rooms", [])
		for r in data["rooms"]:
			if not r.get("room"):
				continue
			g.append("rooms", {
				"room": r["room"],
				"room_type": frappe.db.get_value("Hotel Room", r["room"], "room_type"),
				"rate_plan": r.get("rate_plan") or None,
				"board_type": r.get("board_type") or None,
				"discount_type": r.get("discount_type") or None,
				"discount_value": flt(r.get("discount_value")),
			})
	g.status = g.status or "Tentative"
	g.save()
	return g.name


# =========================================================================== company accounts


@frappe.whitelist()
def company_accounts():
	_require()
	rows = frappe.get_all(
		"Guest Folio", {"is_company_master": 1, "status": ["!=", "Cancelled"]},
		["name", "company", "status", "total_charges", "total_payments", "outstanding_balance", "modified"],
		order_by="outstanding_balance desc",
	)
	for r in rows:
		r["unpaid_invoices"] = frappe.db.sql(
			"""select coalesce(sum(outstanding_amount),0) from `tabSales Invoice`
			where customer=%s and docstatus=1 and outstanding_amount>0""", r.company,
		)[0][0]
		r["in_house"] = frappe.db.count("Hotel Reservation", {"company": r.company, "status": "Checked In"})
	return rows


@frappe.whitelist()
def create_company_account(customer):
	"""Open a company master folio (city ledger) for a customer."""
	_require(SUPERVISOR_ROLES)
	if not frappe.db.exists("Customer", customer):
		frappe.throw(_("Customer {0} not found").format(customer))
	existing = frappe.db.get_value("Guest Folio", {"company": customer, "is_company_master": 1, "status": "Open"})
	if existing:
		return existing
	guest = frappe.db.get_value("Guest", {"customer": customer})
	if not guest:
		g = frappe.get_doc({
			"doctype": "Guest", "full_name": frappe.db.get_value("Customer", customer, "customer_name") + " (Company)",
			"customer": customer, "guest_type": "Corporate",
		})
		g.insert(ignore_permissions=True)
		guest = g.name
	f = frappe.get_doc({"doctype": "Guest Folio", "guest": guest, "company": customer, "is_company_master": 1, "status": "Open"})
	f.insert(ignore_permissions=True)
	return f.name


@frappe.whitelist()
def company_statement(customer):
	_require()
	invoices_ = frappe.get_all(
		"Sales Invoice", {"customer": customer, "docstatus": 1},
		["name", "posting_date", "grand_total", "outstanding_amount", "status", "guest_folio"], order_by="posting_date asc",
	)
	payments = frappe.get_all(
		"Payment Entry", {"party_type": "Customer", "party": customer, "docstatus": 1},
		["name", "posting_date", "payment_type", "paid_amount", "unallocated_amount", "mode_of_payment", "reference_no"],
		order_by="posting_date asc",
	)
	billed = sum(flt(i.grand_total) for i in invoices_)
	received = sum(flt(p.paid_amount) * (1 if p.payment_type == "Receive" else -1) for p in payments)
	return {"customer": customer, "invoices": invoices_, "payments": payments, "billed": billed, "received": received, "balance": billed - received}


# =========================================================================== payments & refunds


@frappe.whitelist()
def payments(from_date=None, to_date=None, cashier=None, mode_of_payment=None):
	_require()
	from_date = from_date or nowdate()
	to_date = to_date or from_date
	filters = {"docstatus": 1, "posting_date": ["between", [from_date, to_date]], "party_type": "Customer"}
	if cashier:
		filters["cashier"] = cashier
	if mode_of_payment:
		filters["mode_of_payment"] = mode_of_payment
	fields = ["name", "posting_date", "payment_type", "party", "party_name", "paid_amount", "mode_of_payment", "reference_no", "creation", "remarks"]
	if frappe.db.has_column("Payment Entry", "cashier"):
		fields.append("cashier")
	if frappe.db.has_column("Payment Entry", "room_number"):
		fields.append("room_number")
	rows = frappe.get_all("Payment Entry", filters, fields, order_by="creation desc", limit=1000)
	rows = [r for r in rows if r.reference_no and frappe.db.exists("Guest Folio", r.reference_no)]
	by_mode = {}
	for r in rows:
		sign = 1 if r.payment_type == "Receive" else -1
		by_mode[r.mode_of_payment or "-"] = by_mode.get(r.mode_of_payment or "-", 0) + sign * flt(r.paid_amount)
	return {"rows": rows, "by_mode": by_mode, "net": sum(by_mode.values())}


@frappe.whitelist()
def refund(folio, amount, mode_of_payment, hotel_reception, reason=None):
	"""Pay back a guest's credit (excess payment). Like hospitality_core's issue_folio_refund,
	but with the site's company instead of the hardcoded one. The core's Payment Entry hook
	posts the REFUND line on the folio."""
	_require(SUPERVISOR_ROLES)
	amount = flt(amount)
	f = frappe.get_doc("Guest Folio", folio)
	credit = -flt(f.outstanding_balance)
	if amount <= 0 or amount > credit + 0.01:
		frappe.throw(_("Refund must be more than 0 and at most the guest's credit of {0}.").format(frappe.format_value(credit, "Currency")))
	company = _company()
	from hospitality_rfid.billing import folio_customer

	customer = folio_customer(f)
	paid_from = frappe.db.get_value("Mode of Payment Account", {"parent": mode_of_payment, "company": company}, "default_account")
	if not paid_from:
		frappe.throw(_("Mode of Payment {0} has no default account for {1}.").format(mode_of_payment, company))
	receivable = frappe.db.get_value("Company", company, "default_receivable_account")
	pe = frappe.get_doc({
		"doctype": "Payment Entry", "company": company, "payment_type": "Pay", "posting_date": nowdate(),
		"party_type": "Customer", "party": customer, "paid_from": paid_from, "paid_to": receivable,
		"paid_amount": amount, "received_amount": amount, "source_exchange_rate": 1, "target_exchange_rate": 1,
		"mode_of_payment": mode_of_payment, "hotel_reception": hotel_reception, "reference_no": folio,
		"reference_date": nowdate(), "room_number": f.room, "cashier": frappe.session.user,
		"remarks": f"Refund to {customer} | Folio {folio}" + (f" | {reason}" if reason else ""),
	})
	cashier = frappe.session.user
	with _as_admin():
		pe.cashier = cashier
		pe.insert(ignore_permissions=True)
		pe.submit()
	return pe.name


# =========================================================================== night audit / end of day


@frappe.whitelist()
def audit_preview():
	_require(SUPERVISOR_ROLES)
	today = nowdate()
	no_shows = frappe.get_all("Hotel Reservation", {"status": "Reserved", "arrival_date": ["<", today]},
		["name", "guest", "room", "arrival_date"], order_by="arrival_date asc")
	in_house = frappe.get_all("Hotel Reservation", {"status": "Checked In"}, ["name", "room", "folio", "departure_date"])
	charged = set(frappe.db.sql_list(
		"""select parent from `tabFolio Transaction` where item='ROOM-RENT' and posting_date=%s and is_void=0""", today))
	overstays = [r for r in in_house if getdate(r.departure_date) <= getdate(today)]
	return {
		"date": today, "no_shows": no_shows,
		"to_charge": [r for r in in_house if r.folio not in charged], "already_charged": len([r for r in in_house if r.folio in charged]),
		"overstays": overstays,
		"scheduled_note": _("hospitality_core runs this automatically every day at 14:00."),
	}


@frappe.whitelist()
def run_audit():
	_require(SUPERVISOR_ROLES)
	from hospitality_rfid.pricing import apply_patches

	apply_patches()
	from hospitality_core.hospitality_core.api.night_audit import run_daily_audit

	before = frappe.db.count("Folio Transaction", {"item": "ROOM-RENT", "posting_date": nowdate(), "is_void": 0})
	run_daily_audit()
	after = frappe.db.count("Folio Transaction", {"item": "ROOM-RENT", "posting_date": nowdate(), "is_void": 0})
	errors = frappe.get_all("Error Log", {"method": ["like", "Night Audit Error%"], "creation": [">=", nowdate()]}, pluck="method", limit=20)
	return {"posted": after - before, "errors": errors}


@frappe.whitelist()
def end_of_day(date=None):
	_require()
	date = date or nowdate()
	pays = payments(date, date)
	charges = frappe.db.sql(
		"""select ft.item, coalesce(max(i.item_name), ft.item) as description, count(*) as line_count, sum(ft.amount) as amount
		from `tabFolio Transaction` ft left join `tabItem` i on i.name = ft.item
		where ft.posting_date=%s and ft.is_void=0 and ft.item not in ('PAYMENT','REFUND','TRANSFER','TRANSFER-GROUP','REFUND-TRANSFER','BALANCE-TRANSFER')
		group by ft.item order by amount desc""", date, as_dict=True)
	by_cashier = {}
	for r in pays["rows"]:
		c = r.get("cashier") or "-"
		by_cashier[c] = by_cashier.get(c, 0) + flt(r.paid_amount) * (1 if r.payment_type == "Receive" else -1)
	occ = occupancy(date, date)["days"][0]
	return {
		"date": date, "charges": charges, "charges_total": sum(flt(c.amount) for c in charges),
		"payments_by_mode": pays["by_mode"], "payments_by_cashier": by_cashier, "payments_total": pays["net"],
		"occupancy": occ,
		"arrivals": frappe.db.count("Hotel Reservation", {"arrival_date": date, "status": ["in", ["Checked In", "Checked Out"]]}),
		"departures": frappe.db.count("Hotel Reservation", {"departure_date": date, "status": "Checked Out"}),
		"no_shows": frappe.db.count("Hotel Reservation", {"arrival_date": date, "status": "Cancelled"}),
		"invoices": frappe.get_all("Sales Invoice", {"guest_folio": ["is", "set"], "posting_date": date, "docstatus": 1},
			["name", "customer_name", "grand_total", "outstanding_amount"]),
	}


# =========================================================================== reports


def occupancy(from_date, to_date):
	rooms = frappe.db.count("Hotel Room", {"is_enabled": 1})
	days = []
	d, end = getdate(from_date), getdate(to_date)
	while d <= end:
		occ = frappe.db.sql(
			"""select count(*) from `tabHotel Reservation`
			where status in ('Checked In','Checked Out') and arrival_date<=%s and departure_date>%s""", (d, d))[0][0]
		rev = flt(frappe.db.sql(
			"""select coalesce(sum(amount),0) from `tabFolio Transaction`
			where item='ROOM-RENT' and is_void=0 and posting_date=%s""", d)[0][0])
		days.append({
			"date": str(d), "rooms": rooms, "occupied": occ,
			"occupancy_pct": round(occ * 100.0 / rooms, 1) if rooms else 0,
			"room_revenue": rev, "adr": round(rev / occ, 2) if occ else 0, "revpar": round(rev / rooms, 2) if rooms else 0,
		})
		d = add_days(d, 1)
	return {"days": days}


@frappe.whitelist()
def report(from_date, to_date):
	_require()
	if date_diff(to_date, from_date) > 92:
		frappe.throw(_("Pick a range of at most 3 months."))
	occ = occupancy(from_date, to_date)["days"]
	occupied = sum(x["occupied"] for x in occ)
	available = sum(x["rooms"] for x in occ)
	room_rev = sum(x["room_revenue"] for x in occ)
	other = frappe.db.sql(
		"""select item, sum(amount) as amount from `tabFolio Transaction`
		where is_void=0 and posting_date between %s and %s
		and item not in ('ROOM-RENT','PAYMENT','REFUND','TRANSFER','TRANSFER-GROUP','REFUND-TRANSFER','BALANCE-TRANSFER')
		group by item order by amount desc""", (from_date, to_date), as_dict=True)
	by_type = frappe.db.sql(
		"""select r.room_type, count(distinct r.name) as stays, coalesce(sum(ft.amount),0) as revenue
		from `tabFolio Transaction` ft join `tabGuest Folio` f on f.name=ft.parent
		join `tabHotel Reservation` r on r.name=f.reservation
		where ft.item='ROOM-RENT' and ft.is_void=0 and ft.posting_date between %s and %s
		group by r.room_type order by revenue desc""", (from_date, to_date), as_dict=True)
	agents = []
	if frappe.db.has_column("Hotel Reservation", "booking_agent"):
		agents = frappe.db.sql(
			"""select r.booking_agent, ba.agent_name, count(*) as bookings,
			sum(datediff(r.departure_date, r.arrival_date)) as nights, sum(r.agent_commission_amount) as commission
			from `tabHotel Reservation` r join `tabBooking Agent` ba on ba.name=r.booking_agent
			where r.booking_agent is not null and r.status!='Cancelled' and r.arrival_date between %s and %s
			group by r.booking_agent, ba.agent_name order by bookings desc""", (from_date, to_date), as_dict=True)
	return {
		"days": occ,
		"summary": {
			"occupancy_pct": round(occupied * 100.0 / available, 1) if available else 0,
			"room_nights": occupied, "room_revenue": room_rev,
			"adr": round(room_rev / occupied, 2) if occupied else 0, "revpar": round(room_rev / available, 2) if available else 0,
			"other_revenue": sum(flt(o.amount) for o in other),
		},
		"other": other, "by_room_type": by_type, "agents": agents,
	}


# =========================================================================== booking agents (front desk side)


@frappe.whitelist()
def agent_requests(status="Pending"):
	_require()
	filters = {"status": status} if status else {}
	rows = frappe.get_all(
		"Agent Booking Request", filters,
		["name", "booking_agent", "source", "status", "guest_name", "guest_phone", "guest_email", "room_type", "board_type", "arrival_date", "departure_date",
		 "adults", "children", "nightly_rate", "total_amount", "commission_percent", "reservation", "special_requests",
		 "agent_reference", "decline_reason", "creation"],
		order_by="arrival_date asc, creation asc", limit=300,
	)
	names = dict(frappe.get_all("Booking Agent", ["name", "agent_name"], as_list=True))
	for r in rows:
		r["agent_name"] = names.get(r.booking_agent, r.booking_agent) if r.booking_agent else None
		r["nights"] = date_diff(r.departure_date, r.arrival_date)
		r["free_rooms"] = [x.name for x in free_rooms(str(r.arrival_date), str(r.departure_date), r.room_type)] if r.status == "Pending" else []
	return rows


@frappe.whitelist()
def approve_agent_request(name, room, hotel_reception=None):
	_require()
	req = frappe.get_doc("Agent Booking Request", name)
	if req.status != "Pending":
		frappe.throw(_("This request is already {0}.").format(req.status))
	guest = None
	if req.identification_no:
		guest = frappe.db.get_value("Guest", {"identification_no": req.identification_no})
	if not guest and req.guest_phone:
		guest = frappe.db.get_value("Guest", {"mobile_no": req.guest_phone, "full_name": req.guest_name})
	if not guest:
		gname = req.guest_name
		if frappe.db.exists("Guest", gname):
			gname = f"{req.guest_name} ({req.name})"
		g = frappe.get_doc({
			"doctype": "Guest", "full_name": gname, "guest_type": "Regular", "mobile_no": req.guest_phone,
			"email_id": req.guest_email, "identification_type": req.identification_type, "identification_no": req.identification_no,
		})
		g.insert(ignore_permissions=True)
		guest = g.name
	reception = hotel_reception or (frappe.get_all("Hotel Reception", pluck="name", limit=1) or [None])[0]
	res = frappe.get_doc({
		"doctype": "Hotel Reservation", "hotel_reception": reception, "guest": guest,
		"room_type": req.room_type, "room": room, "board_type": req.board_type, "status": "Reserved",
		"arrival_date": req.arrival_date, "departure_date": req.departure_date,
		"booking_agent": req.booking_agent or None, "agent_booking_request": req.name,
		"agent_commission_percent": req.commission_percent,
		"agent_commission_amount": flt(req.total_amount) * flt(req.commission_percent) / 100,
		"allow_pos_posting": 1,
	})
	res.insert()
	req.db_set({"status": "Approved", "reservation": res.name})
	from hospitality_rfid.api.online_booking import notify_decision

	notify_decision(req, True, reservation=res.name)
	return res.name


@frappe.whitelist()
def decline_agent_request(name, reason):
	_require()
	req = frappe.get_doc("Agent Booking Request", name)
	if req.status != "Pending":
		frappe.throw(_("This request is already {0}.").format(req.status))
	req.db_set({"status": "Declined", "decline_reason": reason})
	from hospitality_rfid.api.online_booking import notify_decision

	notify_decision(req, False, reason=reason)
	return True


@frappe.whitelist()
def agents():
	_require()
	rows = frappe.get_all("Booking Agent", ["name", "agent_name", "agent_code", "status", "commission_percent", "email", "phone", "user", "contact_person"],
		order_by="agent_name asc")
	for r in rows:
		r["pending"] = frappe.db.count("Agent Booking Request", {"booking_agent": r.name, "status": "Pending"})
		r["bookings"] = frappe.db.count("Hotel Reservation", {"booking_agent": r.name, "status": ["!=", "Cancelled"]}) \
			if frappe.db.has_column("Hotel Reservation", "booking_agent") else 0
	return rows


@frappe.whitelist()
def save_agent(data):
	"""Create/update an agent. New agents get a website login (welcome email with a
	set-password link, if outgoing email is configured)."""
	_require(SUPERVISOR_ROLES)
	data = frappe.parse_json(data)
	doc = frappe.get_doc("Booking Agent", data["name"]) if data.get("name") else frappe.new_doc("Booking Agent")
	for f in ("agent_name", "agent_code", "status", "commission_percent", "email", "phone", "contact_person", "notes", "customer"):
		if f in data:
			doc.set(f, data[f])
	if doc.agent_code:
		doc.agent_code = doc.agent_code.strip().upper().replace(" ", "")
	doc.save(ignore_permissions=True)
	info = {"name": doc.name}
	if not doc.user:
		info.update(_ensure_agent_user(doc))
	elif doc.status == "Disabled":
		frappe.db.set_value("User", doc.user, "enabled", 0)
	else:
		frappe.db.set_value("User", doc.user, "enabled", 1)
	return info


def _ensure_agent_user(agent):
	email = (agent.email or "").strip().lower()
	if not email:
		frappe.throw(_("Agent email is required to create a login."))
	if frappe.db.exists("User", email):
		user = frappe.get_doc("User", email)
		if user.user_type == "System User":
			frappe.throw(_("{0} is a staff login; use a separate email for the agent.").format(email))
	else:
		user = frappe.get_doc({
			"doctype": "User", "email": email, "first_name": agent.contact_person or agent.agent_name,
			"user_type": "Website User", "send_welcome_email": 1,
		})
		user.flags.ignore_permissions = True
		user.insert()
	user.add_roles("Booking Agent")
	frappe.db.set_value("Booking Agent", agent.name, "user", user.name)
	return {"user": user.name, "welcome_email": True}


@frappe.whitelist()
def reset_agent_password(name):
	_require(SUPERVISOR_ROLES)
	user = frappe.db.get_value("Booking Agent", name, "user")
	if not user:
		frappe.throw(_("This agent has no login yet."))
	pwd = random_string(10)
	from frappe.utils.password import update_password

	update_password(user, pwd)
	return {"user": user, "password": pwd}


@frappe.whitelist()
def search_customers(txt="", limit=10):
	"""Customer lookup for front desk users (they usually have no Customer read access)."""
	_require()
	like = f"%{txt}%"
	return [
		{"value": c.name, "description": c.customer_name if c.customer_name != c.name else (c.customer_group or "")}
		for c in frappe.get_all(
			"Customer", filters={"disabled": 0}, or_filters=[["name", "like", like], ["customer_name", "like", like]],
			fields=["name", "customer_name", "customer_group"], limit=cint(limit) or 10, order_by="customer_name asc",
		)
	]


# =========================================================================== online booking settings


@frappe.whitelist()
def get_online_booking():
	_require(SUPERVISOR_ROLES)
	s = frappe.get_single("Online Booking Settings")
	return {"settings": s.as_dict(), "agents": frappe.get_all("Booking Agent", {"status": "Active"}, ["name", "agent_name"], order_by="agent_name asc")}


@frappe.whitelist()
def save_online_booking(data):
	_require(SUPERVISOR_ROLES)
	data = frappe.parse_json(data)
	s = frappe.get_single("Online Booking Settings")
	for f in ("enabled", "page_title", "intro_text", "notify_email", "send_guest_emails", "max_nights", "max_advance_days",
			"require_email", "require_phone", "show_prices", "allow_agent_links", "allowed_domains", "terms"):
		if f in data:
			s.set(f, data[f])
	s.save(ignore_permissions=True)
	return s.as_dict()
