"""Board-based room pricing for hospitality_core.

Price rule: when a reservation has a Board Type, the nightly base rate is that board's
rate on the reservation's room type (Hotel Room Type → Board Rates). Without a board
(or if the room type has no rate for it) hospitality_core's normal rule applies:
valid Room Rate Plan, otherwise the room type's Default Rate. Discounts and
complimentary stays are applied on top by the core, as before.

hospitality_core prices every charge through night_audit.get_rate(rate_plan, room_type, date),
which never sees the reservation. We give it that context instead of copying core code:
  * check-in   -> HotelReservation.process_check_in   (class override, see overrides/)
  * night audit-> night_audit.process_single_reservation (wrapped below)
  * previews   -> reservation.get_room_rate            (whitelisted override)
Each sets `frappe.local.flags.board_pricing` while the core runs; the wrapped get_rate reads it.
"""

from contextlib import contextmanager

import frappe
from frappe import _
from frappe.utils import flt

_PATCHED = "_hospitality_rfid_board_pricing"


# --------------------------------------------------------------------------- lookups


def board_rate(room_type, board_type):
	"""Rate for this board on this room type, or None if the room type doesn't offer it."""
	if not (room_type and board_type):
		return None
	row = frappe.db.sql(
		"""select rate from `tabRoom Type Board Rates`
		where parent=%s and parenttype='Hotel Room Type' and board_type=%s limit 1""",
		(room_type, board_type),
	)
	return flt(row[0][0]) if row else None


def board_options(room_type):
	if not room_type:
		return []
	# plain SQL: child-table reads via get_all need parent_doctype on newer Frappe
	return frappe.db.sql(
		"""select board_type, rate from `tabRoom Type Board Rates`
		where parent=%s and parenttype='Hotel Room Type' order by idx asc""",
		room_type,
		as_dict=True,
	)


@frappe.whitelist()
def get_board_options(room_type):
	"""Boards priced for a room type (used to filter the Board Type field)."""
	return board_options(room_type)


# --------------------------------------------------------------------------- pricing context


@contextmanager
def pricing_for(room_type, board_type):
	flags = frappe.local.flags
	previous = flags.get("board_pricing")
	flags.board_pricing = {"room_type": room_type, "board_type": board_type}
	try:
		yield
	finally:
		flags.board_pricing = previous


def _wrap_get_rate(original):
	def get_rate(rate_plan, room_type, date):
		ctx = frappe.local.flags.get("board_pricing")
		if ctx and ctx.get("board_type") and ctx.get("room_type") == room_type:
			rate = board_rate(room_type, ctx["board_type"])
			if rate is not None:
				return rate
		return original(rate_plan, room_type, date)

	get_rate._board_original = original
	return get_rate


def _wrap_process_single_reservation(original):
	def process_single_reservation(res, posting_date):
		board = res.get("board_type") if hasattr(res, "get") else None
		if board is None and res.get("name"):
			board = frappe.db.get_value("Hotel Reservation", res.name, "board_type")
		with pricing_for(res.get("room_type"), board):
			return original(res, posting_date)

	process_single_reservation._board_original = original
	return process_single_reservation


def get_income_account(item_code, company):
	"""Fixed copy of hospitality_core.api.invoicing.get_income_account.
	The core looks up a non-existent DocType "Item Group Default" and crashes Create Invoice;
	ERPNext keeps item-group defaults in "Item Default" rows whose parenttype is "Item Group".
	Order: Item default > Item Group default > Company default income account."""
	account = frappe.db.get_value(
		"Item Default", {"parent": item_code, "parenttype": "Item", "company": company}, "income_account"
	)
	if not account:
		item_group = frappe.db.get_value("Item", item_code, "item_group")
		if item_group:
			account = frappe.db.get_value(
				"Item Default", {"parent": item_group, "parenttype": "Item Group", "company": company}, "income_account"
			)
	if not account:
		account = frappe.get_cached_value("Company", company, "default_income_account")
	return account


def _fix_core_invoicing():
	try:
		from hospitality_core.hospitality_core.api import invoicing
	except ImportError:
		return
	if getattr(invoicing, _PATCHED, False):
		return
	invoicing.get_income_account = get_income_account
	setattr(invoicing, _PATCHED, True)


def apply_patches(*args, **kwargs):
	"""Idempotent. Runs before every request and background job (hooks.py) and when the
	Hotel Reservation controller is loaded, so night audit, check-in and previews all see it.
	Also fixes hospitality_core's invoice income-account lookup."""
	_fix_core_invoicing()
	from hospitality_rfid.billing import apply_patches as apply_billing_patches

	apply_billing_patches()
	try:
		from hospitality_core.hospitality_core.api import night_audit
		from hospitality_core.hospitality_core.doctype.hotel_reservation import hotel_reservation
	except ImportError:
		return
	if getattr(night_audit, _PATCHED, False):
		return
	patched_rate = _wrap_get_rate(night_audit.get_rate)
	night_audit.get_rate = patched_rate
	# hotel_reservation.py did `from ...night_audit import get_rate` at import time
	hotel_reservation.get_rate = patched_rate
	night_audit.process_single_reservation = _wrap_process_single_reservation(
		night_audit.process_single_reservation
	)
	setattr(night_audit, _PATCHED, True)


# --------------------------------------------------------------------------- preview API


@frappe.whitelist()
def get_room_rate(room=None, rate_plan=None, room_type=None, arrival_date=None,
		discount_type=None, discount_value=None, is_complimentary=None, board_type=None):
	"""Replaces hospitality_core.api.reservation.get_room_rate (override_whitelisted_methods):
	same result, plus board pricing and the board used."""
	apply_patches()
	from hospitality_core.hospitality_core.api.reservation import get_room_rate as core_get_room_rate

	if room and not room_type:
		room_type = frappe.db.get_value("Hotel Room", room, "room_type")
	with pricing_for(room_type, board_type):
		out = core_get_room_rate(room=room, rate_plan=rate_plan, room_type=room_type, arrival_date=arrival_date,
			discount_type=discount_type, discount_value=discount_value, is_complimentary=is_complimentary)
	out["board_type"] = board_type if board_rate(room_type, board_type) is not None else None
	return out


# --------------------------------------------------------------------------- validation


def _board_from_group(doc):
	"""hospitality_core creates group reservations without a board: take it from the group
	(room row first, then the group's own Board Type)."""
	if not doc.get("group_booking") or doc.get("board_type"):
		return
	row_board = frappe.db.get_value(
		"Hotel Group Booking Room", {"parent": doc.group_booking, "room": doc.room}, "board_type"
	) if frappe.db.has_column("Hotel Group Booking Room", "board_type") else None
	group_board = frappe.db.get_value("Hotel Group Booking", doc.group_booking, "board_type") \
		if frappe.db.has_column("Hotel Group Booking", "board_type") else None
	for b in (row_board, group_board):
		if b and board_rate(doc.room_type, b) is not None:
			doc.board_type = b
			return


def validate_board(doc):
	_board_from_group(doc)
	board, room_type = doc.get("board_type"), doc.get("room_type")
	if board and not room_type:
		frappe.throw(_("Select a Room Type before choosing a Board Type."))
	if board and board_rate(room_type, board) is None:
		frappe.throw(
			_("Room type {0} has no rate for board {1}. Add it under Board Rates on the room type, or choose another board.").format(
				frappe.bold(room_type), frappe.bold(board)
			)
		)
	# Required when the room type is priced by board - only for new bookings or a changed
	# room type, so older reservations can still be checked out / saved.
	if not board and room_type and (doc.is_new() or doc.has_value_changed("room_type")):
		if board_options(room_type):
			frappe.throw(_("Select a Board Type – room type {0} is priced by board.").format(frappe.bold(room_type)))
