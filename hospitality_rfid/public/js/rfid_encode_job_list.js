frappe.listview_settings["RFID Encode Job"] = {
	add_fields: ["status"],
	get_indicator(doc) {
		const colors = { Queued: "blue", Processing: "orange", Completed: "green", Failed: "red", Cancelled: "gray" };
		return [__(doc.status), colors[doc.status] || "gray", "status,=," + doc.status];
	},
};
