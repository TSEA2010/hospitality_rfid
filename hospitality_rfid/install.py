import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

MODULE = "Hospitality RFID"


def get_custom_fields():
	return {
		"Hotel Room": [
			{
				"fieldname": "rfid_lock_section",
				"fieldtype": "Section Break",
				"label": "Door Lock",
				"insert_after": "warehouse",
				"collapsible": 1,
			},
			{
				"fieldname": "lock_room_code",
				"fieldtype": "Data",
				"label": "Lock Room Code",
				"insert_after": "rfid_lock_section",
				"description": "Room / lock number exactly as programmed into the door lock "
				"(defaults to the room number if empty).",
			},
			{
				"fieldname": "lock_building",
				"fieldtype": "Data",
				"label": "Lock Building No",
				"insert_after": "lock_room_code",
				"default": "1",
			},
			{
				"fieldname": "rfid_lock_cb",
				"fieldtype": "Column Break",
				"insert_after": "lock_building",
			},
			{
				"fieldname": "lock_floor",
				"fieldtype": "Data",
				"label": "Lock Floor No",
				"insert_after": "rfid_lock_cb",
				"description": "Defaults to the room's Floor if empty.",
			},
			{
				"fieldname": "lock_id",
				"fieldtype": "Data",
				"label": "Lock ID / Serial",
				"insert_after": "lock_floor",
				"description": "Optional. Needed only for online / BLE lock systems.",
			},
		],
		"Sales Invoice": [
			{
				"fieldname": "guest_folio",
				"fieldtype": "Link",
				"label": "Guest Folio",
				"options": "Guest Folio",
				"insert_after": "customer_name",
				"read_only": 1,
				"in_standard_filter": 1,
				"no_copy": 1,
			},
		],
		"Hotel Group Booking": [
			{
				"fieldname": "board_type",
				"fieldtype": "Link",
				"label": "Board Type",
				"options": "Board Type",
				"insert_after": "discount_value",
				"description": "Meal plan for every room in the group (a room row can override it).",
			},
		],
		"Hotel Group Booking Room": [
			{
				"fieldname": "board_type",
				"fieldtype": "Link",
				"label": "Board Type",
				"options": "Board Type",
				"insert_after": "rate_plan",
				"in_list_view": 1,
			},
		],
		"Hotel Room Type": [
			{
				"fieldname": "board_rates",
				"fieldtype": "Table",
				"label": "Board Rates",
				"options": "Room Type Board Rates",
				"insert_after": "default_rate",
			},
		],
		"Hotel Reservation": [
			{
				"fieldname": "board_type",
				"fieldtype": "Link",
				"label": "Board Type",
				"options": "Board Type",
				"insert_after": "room",
				"read_only_depends_on": "eval:!doc.room_type",
				"in_list_view": 0,
				"in_standard_filter": 1,
				"description": "Meal plan. Sets the nightly rate from the room type's Board Rates.",
			},
			{
				"fieldname": "agent_section",
				"fieldtype": "Section Break",
				"label": "Booking Agent",
				"insert_after": "board_type",
				"collapsible": 1,
				"depends_on": "eval:doc.booking_agent",
			},
			{
				"fieldname": "booking_agent",
				"fieldtype": "Link",
				"label": "Booking Agent",
				"options": "Booking Agent",
				"insert_after": "agent_section",
				"in_standard_filter": 1,
			},
			{
				"fieldname": "agent_booking_request",
				"fieldtype": "Link",
				"label": "Agent Booking Request",
				"options": "Agent Booking Request",
				"insert_after": "booking_agent",
				"read_only": 1,
			},
			{
				"fieldname": "agent_cb",
				"fieldtype": "Column Break",
				"insert_after": "agent_booking_request",
			},
			{
				"fieldname": "agent_commission_percent",
				"fieldtype": "Percent",
				"label": "Agent Commission %",
				"insert_after": "agent_cb",
			},
			{
				"fieldname": "agent_commission_amount",
				"fieldtype": "Currency",
				"label": "Agent Commission",
				"insert_after": "agent_commission_percent",
				"read_only": 1,
			},
			{
				"fieldname": "rfid_key_cards_section",
				"fieldtype": "Section Break",
				"label": "Key Cards",
				"insert_after": "folio",
				"depends_on": "eval:!doc.__islocal",
			},
			{
				"fieldname": "rfid_key_cards_html",
				"fieldtype": "HTML",
				"label": "Key Cards",
				"insert_after": "rfid_key_cards_section",
			},
		],
	}


def make_roles():
	for role in ("RFID Agent", "Booking Agent"):
		if not frappe.db.exists("Role", role):
			frappe.get_doc({"doctype": "Role", "role_name": role, "desk_access": 0}).insert(ignore_permissions=True)
	# hospitality_core roles normally exist, but make sure ours don't fail without them
	for role in ("Frontdesk Supervisor", "Hospitality User"):
		if not frappe.db.exists("Role", role):
			frappe.get_doc({"doctype": "Role", "role_name": role}).insert(ignore_permissions=True)


def after_install():
	make_roles()
	create_custom_fields(get_custom_fields(), update=True)
	ensure_core_composite_fields()
	from hospitality_rfid.patches.v0_2.add_front_office_link import execute as add_front_office_link

	add_front_office_link()
	from hospitality_rfid.patches.v0_2.grant_front_office_permissions import execute as grant_permissions

	grant_permissions()
	frappe.get_single("Online Booking Settings").save(ignore_permissions=True)  # materialise defaults
	from hospitality_rfid.patches.v0_3.seed_board_types import execute as seed_board_types

	seed_board_types()
	settings = frappe.get_single("RFID Lock Settings")
	settings.save(ignore_permissions=True)  # materialise defaults
	frappe.db.commit()


def ensure_core_composite_fields():
	"""hospitality_core's Sales/POS Invoice submit hooks read Item.is_composite_item, but its
	install hook points at a module that may be missing, so the field is often never created
	and every invoice submit fails with "Unknown column 'is_composite_item'". Create it if missing."""
	if frappe.db.has_column("Item", "is_composite_item"):
		return
	try:
		from hospitality_core.setup_script.composite_item_setup import setup_composite_item_fields
	except ImportError:
		return
	setup_composite_item_fields()


def after_migrate():
	make_roles()
	create_custom_fields(get_custom_fields(), update=True)
	ensure_core_composite_fields()


