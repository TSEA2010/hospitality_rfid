"""Folio billing the ERPNext way.

* Payments are Payment Entries against the customer (advances) – hospitality_core already does this.
* "Invoice" builds a draft Sales Invoice per payer on the folio from its CHARGES only
  (Guest lines -> guest's customer, Company/Group lines -> the company; transfers ignored)
  (payments are not invoice lines). Discounts/complimentary lines become the invoice discount.
  The folio's Payment Entries are attached as advances, so the invoice reconciles them.
* Closing the folio (check-out, or closing it by hand) refreshes and SUBMITS the invoice:
  revenue is recognised there (Dr Debtors / Cr Income), and any eTIMS app on the site fires.
* A payment made after the invoice is submitted is linked to it automatically.
* hospitality_core's own revenue-on-payment GL posting is switched off, otherwise revenue would
  be booked twice (once by the payment hook, once by the invoice).
"""

import frappe
from frappe import _
from frappe.utils import flt, nowdate

PAYMENT_ITEMS = ("PAYMENT", "REFUND")
# balance moves between folios - neither charges nor discounts
MOVEMENT_ITEMS = ("TRANSFER", "TRANSFER-GROUP", "REFUND-TRANSFER", "BALANCE-TRANSFER")
ADJUSTMENT_ITEMS = ("DISCOUNT", "COMPLIMENTARY")
_PATCHED = "_hospitality_rfid_billing"


# --------------------------------------------------------------------------- helpers


def _company():
	company = frappe.defaults.get_user_default("Company") or frappe.db.get_single_value("Global Defaults", "default_company")
	if not company:
		frappe.throw(_("Set a default Company (Global Defaults) first."))
	return company


def _guest_customer(guest):
	customer, full_name = frappe.db.get_value("Guest", guest, ["customer", "full_name"])
	if customer:
		return customer
	cust = frappe.get_doc({"doctype": "Customer", "customer_name": full_name or guest, "customer_type": "Individual"})
	cust.insert(ignore_permissions=True)
	frappe.db.set_value("Guest", guest, "customer", cust.name)
	return cust.name


def line_customer(folio, txn):
	"""Who pays this line: Company/Group lines -> the folio's company; Guest lines -> the guest
	(on a company master folio everything goes to the company)."""
	if folio.is_company_master and folio.company:
		return folio.company
	if txn.bill_to in ("Company", "Group") and folio.company:
		return folio.company
	if folio.guest:
		return _guest_customer(folio.guest)
	if folio.company:
		return folio.company
	frappe.throw(_("Folio {0} has no guest or company to bill.").format(folio.name))


def folio_customer(folio):
	"""Main payer of the folio (used for payments)."""
	if folio.is_company_master and folio.company:
		return folio.company
	if folio.guest:
		return _guest_customer(folio.guest)
	return folio.company


def folio_invoices(folio_name, docstatus=None):
	filters = {"guest_folio": folio_name}
	if docstatus is not None:
		filters["docstatus"] = docstatus
	return frappe.get_all(
		"Sales Invoice", filters, ["name", "docstatus", "customer", "grand_total", "outstanding_amount", "status"],
		order_by="creation asc",
	)


def _linked_invoice_status(txn):
	if txn.reference_doctype == "Sales Invoice" and txn.reference_name:
		return frappe.db.get_value("Sales Invoice", txn.reference_name, "docstatus")
	return None


def _is_mirrored(txn):
	"""Copied to a company/group master folio, which bills it."""
	return frappe.db.exists(
		"Folio Transaction",
		{"reference_doctype": "Folio Transaction", "reference_name": txn.name, "parent": ["!=", txn.parent], "is_void": 0},
	)


def _find_draft(folio, customer):
	for d in folio_invoices(folio.name, docstatus=0):
		if d.customer == customer:
			return frappe.get_doc("Sales Invoice", d.name)
	# drafts made by hospitality_core's old invoice button (no guest_folio link yet)
	for t in folio.transactions:
		if t.reference_doctype == "Sales Invoice" and t.reference_name and _linked_invoice_status(t) == 0:
			if frappe.db.get_value("Sales Invoice", t.reference_name, "customer") == customer:
				return frappe.get_doc("Sales Invoice", t.reference_name)
	return None


# --------------------------------------------------------------------------- build / submit


def build_invoices(folio_name, submit=False):
	"""Create or refresh one draft invoice per payer on the folio; optionally submit.
	Returns the invoice names."""
	folio = frappe.get_doc("Guest Folio", folio_name)
	company = _company()

	by_customer, adjustments, payment_entries = {}, {}, []
	for t in folio.transactions:
		if t.is_void or t.item in MOVEMENT_ITEMS:
			continue
		if t.item in PAYMENT_ITEMS:
			if t.reference_doctype == "Payment Entry" and t.reference_name:
				payment_entries.append(t.reference_name)
			elif t.reference_doctype == "Sales Invoice":
				_repair_payment_row(t)  # damaged by hospitality_core's old invoice button
			continue
		if t.reference_doctype == "POS Invoice":
			continue  # already invoiced and posted by the POS Invoice itself
		if _linked_invoice_status(t) == 1:
			continue  # already on a submitted invoice
		if t.bill_to in ("Company", "Group") and not folio.is_company_master and _is_mirrored(t):
			continue  # billed on the master folio
		customer = line_customer(folio, t)
		if flt(t.amount) > 0 and t.item not in ADJUSTMENT_ITEMS:
			by_customer.setdefault(customer, []).append(t)
		elif flt(t.amount) < 0:
			adjustments[customer] = adjustments.get(customer, 0) + -flt(t.amount)

	# Payment Entries carry the folio in reference_no (that is how hospitality_core links them)
	payment_entries += frappe.get_all(
		"Payment Entry",
		{"reference_no": folio.name, "docstatus": 1, "payment_type": "Receive"},
		pluck="name",
		order_by="posting_date asc, creation asc",
	)

	# drop stale drafts for payers that no longer have anything to bill
	for d in folio_invoices(folio.name, docstatus=0):
		if d.customer not in by_customer:
			_unlink(d.name)
			frappe.delete_doc("Sales Invoice", d.name, ignore_permissions=True, force=True)

	names = []
	for customer, charges in by_customer.items():
		names.append(_build_one(folio, company, customer, charges, adjustments.get(customer, 0), payment_entries, submit))
	return names


def _build_one(folio, company, customer, charges, adjustment, payment_entries, submit):
	from hospitality_rfid.pricing import get_income_account

	cost_center = frappe.get_cached_value("Company", company, "cost_center")
	si = _find_draft(folio, customer) or frappe.new_doc("Sales Invoice")
	si.update(
		{
			"customer": customer,
			"company": company,
			"guest_folio": folio.name,
			"posting_date": nowdate(),
			"due_date": nowdate(),
			"set_posting_time": 0,
			"allocate_advances_automatically": 0,
			"ignore_pricing_rule": 1,
			"remarks": _("Folio {0} · Room {1}").format(folio.name, folio.room or "-"),
		}
	)
	si.set("items", [])
	si.set("advances", [])
	for t in charges:
		income_account = get_income_account(t.item, company)
		if not income_account:
			frappe.throw(_("No Income Account for item {0} in {1}. Set it on the Item, Item Group or Company.").format(t.item, company))
		qty = flt(t.qty) or 1
		si.append(
			"items",
			{
				"item_code": t.item,
				"description": t.description or t.item,
				"qty": qty,
				"rate": flt(t.amount) / qty,
				"price_list_rate": flt(t.amount) / qty,
				"discount_percentage": 0,
				"discount_amount": 0,
				"income_account": income_account,
				"cost_center": cost_center,
			},
		)
	si.apply_discount_on = "Grand Total"
	si.additional_discount_percentage = 0
	si.discount_amount = adjustment

	si.set_missing_values()
	si.calculate_taxes_and_totals()
	_attach_advances(si, payment_entries, customer)
	si.flags.ignore_permissions = True
	si.save()

	for t in charges:
		frappe.db.set_value(
			"Folio Transaction", t.name, {"is_invoiced": 1, "reference_doctype": "Sales Invoice", "reference_name": si.name},
			update_modified=False,
		)
	if submit:
		si.submit()
	return si.name


def _attach_advances(si, payment_entries, customer):
	"""The folio's own Payment Entries, oldest first, up to the invoice total."""
	remaining = flt(si.rounded_total or si.grand_total)
	for pe_name in dict.fromkeys(payment_entries):
		if remaining <= 0:
			break
		pe = frappe.db.get_value(
			"Payment Entry", pe_name,
			["name", "docstatus", "payment_type", "party_type", "party", "unallocated_amount", "remarks", "posting_date"], as_dict=True,
		)
		if not pe or pe.docstatus != 1 or pe.payment_type != "Receive" or pe.party_type != "Customer" or pe.party != customer:
			continue
		available = flt(pe.unallocated_amount)
		if available <= 0:
			continue
		alloc = min(available, remaining)
		si.append(
			"advances",
			{
				"reference_type": "Payment Entry",
				"reference_name": pe.name,
				"remarks": pe.remarks,
				"advance_amount": available,
				"allocated_amount": alloc,
				"ref_exchange_rate": 1,
				"difference_posting_date": pe.posting_date,
			},
		)
		remaining -= alloc


def _repair_payment_row(txn):
	"""Point a payment line back at its Payment Entry (description is 'Payment Entry: X (Mode)')."""
	import re

	m = re.search(r"Payment Entry:\s*(\S+)", txn.description or "")
	pe = m.group(1) if m and frappe.db.exists("Payment Entry", m.group(1)) else None
	frappe.db.set_value(
		"Folio Transaction", txn.name,
		{"is_invoiced": 0, "reference_doctype": "Payment Entry" if pe else None, "reference_name": pe},
		update_modified=False,
	)


def _unlink(si_name):
	for row in frappe.get_all("Folio Transaction", {"reference_doctype": "Sales Invoice", "reference_name": si_name}, pluck="name"):
		frappe.db.set_value("Folio Transaction", row, {"is_invoiced": 0, "reference_doctype": None, "reference_name": None}, update_modified=False)


def finalize_folio(folio_name):
	"""Submit the folio's invoice on close. Never blocks the check-out: on error the invoice
	is left as a draft and the clerk is told why."""
	frappe.db.savepoint("hospitality_rfid_billing")
	try:
		with _as_admin():
			names = build_invoices(folio_name, submit=True)
		if names:
			frappe.msgprint(_("Invoice {0} submitted for folio {1}.").format(frappe.bold(", ".join(names)), folio_name), alert=True, indicator="green")
		return names
	except Exception as e:
		frappe.db.rollback(save_point="hospitality_rfid_billing")
		frappe.log_error(title=f"Folio invoice {folio_name}", message=frappe.get_traceback())
		frappe.msgprint(
			_("Folio {0} is closed, but its invoice could not be submitted: {1}. Fix it and use <b>Invoice</b> on the folio.").format(
				folio_name, frappe.utils.strip_html(str(e))
			),
			title=_("Invoice not submitted"),
			indicator="orange",
		)


# --------------------------------------------------------------------------- whitelisted


class _as_admin:
	"""Front desk users create/submit folio invoices without Accounts roles (ERPNext checks
	Sales Invoice/Account permissions deep inside); callers check access first."""

	def __enter__(self):
		self.user = frappe.session.user
		if self.user != "Administrator":
			frappe.set_user("Administrator")

	def __exit__(self, *exc):
		if frappe.session.user != self.user:
			frappe.set_user(self.user)


@frappe.whitelist()
def create_invoice_from_folio(folio_name, submit=0):
	"""Replaces hospitality_core.api.invoicing.create_invoice_from_folio (override_whitelisted_methods):
	builds/refreshes the folio's draft invoice(s). Closed folios are submitted straight away.
	submit=1 bills a company master folio (city ledger) now - those can't close while the
	company still owes, so their invoice is submitted on request."""
	frappe.has_permission("Guest Folio", "read", folio_name, throw=True)
	status, is_master = frappe.db.get_value("Guest Folio", folio_name, ["status", "is_company_master"])
	with _as_admin():
		names = build_invoices(folio_name, submit=status == "Closed" or (frappe.utils.cint(submit) and is_master))
	if not names:
		submitted = folio_invoices(folio_name, docstatus=1)
		if submitted:
			return ", ".join(i.name for i in submitted)
		frappe.throw(_("No charges to invoice on folio {0}.").format(folio_name))
	return ", ".join(names)


# --------------------------------------------------------------------------- hooks


def guest_folio_on_update(doc, method=None):
	"""Folio closed by hand from its form."""
	if doc.status == "Closed" and doc.has_value_changed("status"):
		finalize_folio(doc.name)


def payment_entry_before_validate(doc, method=None):
	"""A folio payment made after the folio's invoice was submitted: allocate it to that invoice."""
	if doc.docstatus != 0 or doc.payment_type != "Receive" or doc.party_type != "Customer":
		return
	if doc.get("references") or not doc.reference_no or not frappe.db.exists("Guest Folio", doc.reference_no):
		return
	remaining = flt(doc.paid_amount)
	for inv in frappe.get_all(
		"Sales Invoice",
		{"guest_folio": doc.reference_no, "docstatus": 1, "outstanding_amount": [">", 0], "customer": doc.party},
		["name", "outstanding_amount", "grand_total", "due_date"],
		order_by="posting_date asc",
	):
		if remaining <= 0:
			break
		alloc = min(remaining, flt(inv.outstanding_amount))
		doc.append(
			"references",
			{
				"reference_doctype": "Sales Invoice",
				"reference_name": inv.name,
				"total_amount": inv.grand_total,
				"outstanding_amount": inv.outstanding_amount,
				"allocated_amount": alloc,
				"due_date": inv.due_date,
			},
		)
		remaining -= alloc


def apply_patches():
	"""Called from pricing.apply_patches (before every request / job)."""
	try:
		from hospitality_core.hospitality_core.api import accounting, invoicing
	except ImportError:
		return
	if getattr(accounting, _PATCHED, False):
		return
	# revenue is recognised by the Sales Invoice now - stop the duplicate "Suspense -> Income" GL
	accounting.handle_payment_income_realization = lambda *a, **k: None
	invoicing.create_invoice_from_folio = create_invoice_from_folio
	setattr(accounting, _PATCHED, True)
