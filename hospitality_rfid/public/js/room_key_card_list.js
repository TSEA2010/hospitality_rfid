frappe.listview_settings["Room Key Card"] = {
	add_fields: ["status", "valid_to"],
	get_indicator(doc) {
		const colors = { Active: "green", "Checked Out": "gray", Revoked: "red", Lost: "orange", Erased: "gray", Expired: "gray" };
		return [__(doc.status), colors[doc.status] || "gray", "status,=," + doc.status];
	},
};
