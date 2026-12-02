import frappe
from frappe import _

no_cache = 1

ALLOWED = {"Hospitality User", "Frontdesk Supervisor", "Hospitality Manager", "System Manager"}


def get_context(context):
	if frappe.session.user == "Guest":
		frappe.local.flags.redirect_location = "/login?redirect-to=/front-office"
		raise frappe.Redirect
	if frappe.session.user != "Administrator" and not (ALLOWED & set(frappe.get_roles())):
		frappe.throw(_("You need the Hospitality User role to open the Front Office."), frappe.PermissionError)

	company = frappe.defaults.get_user_default("Company") or frappe.db.get_single_value("Global Defaults", "default_company")
	context.no_cache = 1
	app_name = frappe.db.get_single_value("Website Settings", "app_name")
	if app_name in (None, "", "Frappe", "ERPNext"):
		app_name = None
	context.hotel_name = app_name or company or "Hotel"
	context.brand_logo = frappe.db.get_single_value("Navbar Settings", "app_logo") or frappe.db.get_single_value("Website Settings", "app_logo")
	context.user_fullname = frappe.utils.get_fullname(frappe.session.user)
	context.asset_version = frappe.get_attr("hospitality_rfid.__version__")
	return context
