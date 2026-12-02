"""Hotel Reservation controller: hospitality_core's class + board pricing."""

import frappe
from hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation import (
	HotelReservation as CoreHotelReservation,
)

from hospitality_rfid.pricing import apply_patches, pricing_for, validate_board

apply_patches()  # this module loads whenever a Hotel Reservation is loaded


class HotelReservation(CoreHotelReservation):
	def before_insert(self):
		# hospitality_core's group confirmation creates reservations without the mandatory
		# Hotel Reception; use the group's other rooms' reception or the first one.
		if not self.get("hotel_reception"):
			reception = None
			if self.get("group_booking"):
				reception = frappe.db.get_value(
					"Hotel Reservation", {"group_booking": self.group_booking, "hotel_reception": ["is", "set"]}, "hotel_reception"
				)
			self.hotel_reception = reception or frappe.db.get_value("Hotel Reception", {}, "name", order_by="creation asc")
		if hasattr(super(), "before_insert"):
			super().before_insert()

	def validate(self):
		super().validate()
		validate_board(self)

	def process_check_in(self):
		apply_patches()
		with pricing_for(self.room_type, self.get("board_type")):
			return super().process_check_in()
