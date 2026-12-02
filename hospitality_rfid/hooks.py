app_name = "hospitality_rfid"
app_title = "Hospitality RFID"
app_publisher = "TSEA"
app_description = "RFID hotel door-lock key cards for erpnext_hospitality_core"
app_email = "josphat.musomba@tsea.co.ke"
app_license = "gpl-2.0"

required_apps = ["frappe", "erpnext", "hospitality_core"]

# Shared front-desk helpers (issue / read / erase dialogs)
app_include_js = ["/assets/hospitality_rfid/js/rfid_keycards.js"]

doctype_js = {
	"Hotel Reservation": "public/js/hotel_reservation_rfid.js",
	"RFID Encoder": "public/js/rfid_encoder.js",
	"Room Key Card": "public/js/room_key_card.js",
}

doctype_list_js = {
	"Room Key Card": "public/js/room_key_card_list.js",
	"RFID Encode Job": "public/js/rfid_encode_job_list.js",
}

# hospitality_core changes reservation status with db_set / frappe.db.set_value
# (check-out, cancel, room move), so doc_events never fire for those transitions.
# We wrap the whitelisted endpoints the front desk actually calls instead.
_HR = "hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation"
override_whitelisted_methods = {
	f"{_HR}.check_out_guest": "hospitality_rfid.api.overrides.check_out_guest",
	f"{_HR}.cancel_reservation": "hospitality_rfid.api.overrides.cancel_reservation",
	"hospitality_core.hospitality_core.api.room_move.process_room_move": "hospitality_rfid.api.overrides.process_room_move",
	"hospitality_core.hospitality_core.api.reservation.get_room_rate": "hospitality_rfid.pricing.get_room_rate",
	"hospitality_core.hospitality_core.api.invoicing.create_invoice_from_folio": "hospitality_rfid.billing.create_invoice_from_folio",
}

# hospitality_core bug: controller class name doesn't match the DocType name
override_doctype_class = {
	"Lost and Found Item": "hospitality_rfid.overrides.lost_and_found.LostandFoundItem",
	# board-based pricing on check-in + board validation
	"Hotel Reservation": "hospitality_rfid.overrides.hotel_reservation.HotelReservation",
}

# board pricing: give hospitality_core's get_rate() the reservation's board (see pricing.py)
before_request = ["hospitality_rfid.pricing.apply_patches"]
before_job = ["hospitality_rfid.pricing.apply_patches"]

doc_events = {
	"Hotel Reservation": {
		# Extending / shortening a stay changes the departure date via a normal save
		"on_update": "hospitality_rfid.api.events.reservation_on_update",
	},
	# folio billing: submit the invoice when a folio is closed by hand
	"Guest Folio": {"on_update": "hospitality_rfid.billing.guest_folio_on_update"},
	# a payment after the invoice is submitted is allocated to it
	"Payment Entry": {"before_validate": "hospitality_rfid.billing.payment_entry_before_validate"},
}

scheduler_events = {
	"cron": {
		# every 5 minutes: expire cards, fail stale jobs, mark encoders offline
		"*/5 * * * *": ["hospitality_rfid.api.tasks.housekeeping"],
	},
}

# booking agents land on their portal after login
role_home_page = {"Booking Agent": "agent-booking"}

# Front Office console (receptionist UI): /front-office
website_route_rules = [
	{"from_route": "/front-office", "to_route": "front_office"},
	{"from_route": "/front-office/<path:app_path>", "to_route": "front_office"},
	# booking agents (website users with the Booking Agent role)
	{"from_route": "/agent-booking", "to_route": "agent_booking"},
	# public booking engine (no login); /book?agent=CODE credits an agent
	{"from_route": "/book", "to_route": "book"},
]

# let the websites listed in Online Booking Settings embed /book in an iframe
after_request = ["hospitality_rfid.api.online_booking.after_request"]

after_install = "hospitality_rfid.install.after_install"
after_migrate = "hospitality_rfid.install.after_migrate"

fixtures = []
