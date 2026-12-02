import frappe
from frappe.utils import cint

no_cache = 1


def get_context(context):
	context.no_cache = 1
	company = frappe.db.get_single_value("Global Defaults", "default_company")
	app_name = frappe.db.get_single_value("Website Settings", "app_name")
	context.hotel_name = app_name if app_name not in (None, "", "Frappe", "ERPNext") else (company or "Hotel")
	context.brand_logo = frappe.db.get_single_value("Website Settings", "app_logo")
	context.embed = cint(frappe.form_dict.get("embed"))
	context.asset_version = frappe.get_attr("hospitality_rfid.__version__")
	return context
