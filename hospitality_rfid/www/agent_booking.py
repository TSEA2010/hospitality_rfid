import frappe
from frappe import _

no_cache = 1


def get_context(context):
	if frappe.session.user == "Guest":
		frappe.local.flags.redirect_location = "/login?redirect-to=/agent-booking"
		raise frappe.Redirect
	agent = frappe.db.get_value("Booking Agent", {"user": frappe.session.user}, ["name", "agent_name", "status"], as_dict=True)
	context.no_cache = 1
	context.agent = agent
	context.allowed = bool(agent and agent.status == "Active")
	company = frappe.db.get_single_value("Global Defaults", "default_company")
	app_name = frappe.db.get_single_value("Website Settings", "app_name")
	context.hotel_name = app_name if app_name not in (None, "", "Frappe", "ERPNext") else (company or "Hotel")
	context.brand_logo = frappe.db.get_single_value("Website Settings", "app_logo")
	context.asset_version = frappe.get_attr("hospitality_rfid.__version__")
	return context
