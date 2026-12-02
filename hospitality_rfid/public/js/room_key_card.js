frappe.ui.form.on("Room Key Card", {
	refresh(frm) {
		const colors = { Active: "green", "Checked Out": "gray", Revoked: "red", Lost: "orange", Erased: "gray", Expired: "gray" };
		frm.page.set_indicator(__(frm.doc.status), colors[frm.doc.status] || "gray");
		frm.disable_save();

		if (frm.doc.status !== "Active") return;
		frm.add_custom_button(__("Report Lost"), () => {
			frappe.prompt(
				{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason / note") },
				(v) =>
					hospitality_rfid.call("report_lost", { key_card: frm.doc.name, reason: v.reason }).then(() => {
						frappe.msgprint(
							__("Card marked lost. Open the reservation and use <b>Key Cards → Issue New Key</b> so the lock rejects this card.")
						);
						frm.reload_doc();
					}),
				__("Report Lost Card")
			);
		});
		frm.add_custom_button(__("Revoke"), () => {
			frappe.prompt(
				{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason"), reqd: 1 },
				(v) => hospitality_rfid.call("revoke_card", { key_card: frm.doc.name, reason: v.reason }).then(() => frm.reload_doc()),
				__("Revoke Card")
			);
		});
	},
});
