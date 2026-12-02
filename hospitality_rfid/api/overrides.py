"""Wrappers around hospitality_core endpoints (see override_whitelisted_methods in hooks.py).

Each wrapper calls the original first; card handling only runs if the original
succeeded, inside the same request/transaction.
"""

import frappe
from frappe import _
from frappe.utils import cint

from hospitality_core.hospitality_core.api import room_move as hc_room_move
from hospitality_core.hospitality_core.doctype.hotel_reservation import hotel_reservation as hc_res

from hospitality_rfid.api import core


def _enabled():
	try:
		return cint(core.settings().enabled)
	except Exception:
		return False


@frappe.whitelist()
def check_out_guest(name):
	result = hc_res.check_out_guest(name)
	folio = frappe.db.get_value("Hotel Reservation", name, "folio")
	if folio and frappe.db.get_value("Guest Folio", folio, "status") == "Closed":
		from hospitality_rfid.billing import finalize_folio

		finalize_folio(folio)
	if _enabled() and cint(core.settings().revoke_on_check_out):
		cards = core.deactivate_reservation_cards(name, "Checked Out", _("Guest checked out"))
		if cards and cint(core.settings().warn_unreturned_cards):
			frappe.msgprint(
				_(
					"{0} key card(s) were deactivated in ERPNext. Collect them and use "
					"<b>Erase Card</b> at the encoder. Unreturned cards keep opening the door "
					"until they expire or the next guest's card is issued."
				).format(len(cards)),
				title=_("Key Cards"),
				indicator="orange",
			)
	return result


@frappe.whitelist()
def cancel_reservation(name):
	result = hc_res.cancel_reservation(name)
	if _enabled() and cint(core.settings().revoke_on_cancel):
		core.deactivate_reservation_cards(name, "Revoked", _("Reservation cancelled"))
	return result


@frappe.whitelist()
def process_room_move(reservation_name, new_room):
	old_room = frappe.db.get_value("Hotel Reservation", reservation_name, "room")
	result = hc_room_move.process_room_move(reservation_name, new_room)
	_check_board_after_move(reservation_name)
	if _enabled():
		core.deactivate_reservation_cards(
			reservation_name, "Revoked", _("Room move {0} → {1}").format(old_room, new_room)
		)
	return result


def _check_board_after_move(reservation_name):
	from hospitality_rfid.pricing import board_rate

	room_type, board = frappe.db.get_value("Hotel Reservation", reservation_name, ["room_type", "board_type"])
	if board and board_rate(room_type, board) is None:
		frappe.db.set_value("Hotel Reservation", reservation_name, "board_type", None)
		frappe.msgprint(
			_("Room type {0} has no rate for board {1}, so the board was cleared and the guest will be "
			  "charged the room type's default rate. Set a board on the reservation if needed.").format(room_type, board),
			title=_("Board Type"),
			indicator="orange",
		)
