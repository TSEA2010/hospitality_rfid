"""Booking agent portal (/agent-booking): agents log in, check availability and prices,
and send booking requests. The front desk approves them in the Front Office console,
which creates the Hotel Reservation (guest pays the hotel, agent earns commission)."""

import frappe
from frappe import _
from frappe.utils import cint, date_diff, flt, getdate, nowdate

from hospitality_rfid.api.front_office import free_rooms
from hospitality_rfid.pricing import board_options, get_room_rate


def current_agent(throw=True):
	"""The active Booking Agent linked to the logged-in user."""
	if frappe.session.user == "Guest":
		if throw:
			frappe.throw(_("Please log in"), frappe.AuthenticationError)
		return None
	agent = frappe.db.get_value(
		"Booking Agent", {"user": frappe.session.user},
		["name", "agent_name", "agent_code", "status", "commission_percent", "email", "contact_person"], as_dict=True,
	)
	if not agent or agent.status != "Active":
		if throw:
			frappe.throw(_("Your login is not linked to an active booking agent account."), frappe.PermissionError)
		return None
	return agent


def _check_dates(arrival_date, departure_date):
	a, d = getdate(arrival_date), getdate(departure_date)
	if a < getdate(nowdate()):
		frappe.throw(_("Arrival can't be in the past."))
	if d <= a:
		frappe.throw(_("Departure must be after arrival."))
	if date_diff(d, a) > 60:
		frappe.throw(_("Stays longer than 60 nights: please contact the hotel."))
	return a, d


@frappe.whitelist()
def get_agent():
	agent = current_agent()
	company = frappe.db.get_single_value("Global Defaults", "default_company")
	return {
		"agent": agent,
		"hotel": company,
		"currency": frappe.db.get_value("Company", company, "default_currency") if company else None,
		"today": nowdate(),
	}


@frappe.whitelist()
def search(arrival_date, departure_date, adults=1, children=0):
	"""Room types with free rooms for the dates, price per board and the agent's commission."""
	from hospitality_rfid.api.online_booking import availability

	agent = current_agent()
	a, d = _check_dates(arrival_date, departure_date)
	return availability(a, d, adults, children, commission_percent=agent.commission_percent)


@frappe.whitelist()
def create_request(data):
	from hospitality_rfid.api.online_booking import make_request

	agent = current_agent()
	data = frappe.parse_json(data)
	_check_dates(data.get("arrival_date"), data.get("departure_date"))
	req = make_request(data, "Agent Portal", agent=agent.name, commission_percent=agent.commission_percent)
	return {"name": req.name}


@frappe.whitelist()
def my_requests(status=None):
	agent = current_agent()
	filters = {"booking_agent": agent.name}
	if status:
		filters["status"] = status
	rows = frappe.get_all(
		"Agent Booking Request", filters,
		["name", "status", "guest_name", "room_type", "board_type", "arrival_date", "departure_date", "nightly_rate",
		 "total_amount", "commission_percent", "reservation", "decline_reason", "agent_reference", "creation"],
		order_by="creation desc", limit=200,
	)
	for r in rows:
		r["nights"] = date_diff(r.departure_date, r.arrival_date)
		r["commission"] = flt(r.total_amount) * flt(r.commission_percent) / 100
		if r.reservation:
			res = frappe.db.get_value("Hotel Reservation", r.reservation, ["status", "room"], as_dict=True) or {}
			r["reservation_status"] = res.get("status")
			r["room"] = res.get("room")
	return rows


@frappe.whitelist()
def cancel_request(name):
	agent = current_agent()
	req = frappe.get_doc("Agent Booking Request", name)
	if req.booking_agent != agent.name:
		frappe.throw(_("Not your booking"), frappe.PermissionError)
	if req.status != "Pending":
		frappe.throw(_("Only pending requests can be cancelled here. Contact the hotel to change a confirmed booking."))
	req.db_set("status", "Cancelled")
	return True
