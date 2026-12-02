frappe.ui.form.on("RFID Encoder", {
	refresh(frm) {
		if (frm.is_new()) return;
		frm.page.set_indicator(__(frm.doc.status), frm.doc.status === "Online" ? "green" : "red");

		const ctx_with_this = () =>
			hospitality_rfid.get_ctx().then((ctx) => {
				ctx.encoders = [{ name: frm.doc.name, status: frm.doc.status }];
				return ctx;
			});

		frm.add_custom_button(__("Read Card"), () => ctx_with_this().then((ctx) => hospitality_rfid.read_card(ctx)), __("Cards"));
		frm.add_custom_button(__("Erase Card"), () => ctx_with_this().then((ctx) => hospitality_rfid.erase_card(ctx)), __("Cards"));

		const sup =
			frappe.user_roles.includes("Frontdesk Supervisor") ||
			frappe.user_roles.includes("System Manager") ||
			frappe.session.user === "Administrator";
		if (sup) {
			frm.add_custom_button(
				__("Issue Staff Card"),
				() => {
					hospitality_rfid.call("default_staff_expiry").then((default_to) => {
						const d = new frappe.ui.Dialog({
							title: __("Issue Staff Card"),
							fields: [
								{ fieldname: "card_type", fieldtype: "Select", label: __("Card Type"), options: "Master\nFloor\nHousekeeping\nEmergency", default: "Housekeeping", reqd: 1 },
								{ fieldname: "holder_name", fieldtype: "Data", label: __("Holder Name"), reqd: 1 },
								{ fieldname: "holder_user", fieldtype: "Link", label: __("Holder User"), options: "User" },
								{ fieldname: "floor", fieldtype: "Data", label: __("Floor"), depends_on: "eval:doc.card_type=='Floor'" },
								{ fieldname: "valid_to", fieldtype: "Datetime", label: __("Valid Until"), default: default_to, reqd: 1 },
							],
							primary_action_label: __("Start Encoding"),
							primary_action: (v) => {
								d.hide();
								hospitality_rfid
									.call("issue_staff_card", Object.assign({ encoder: frm.doc.name }, v))
									.then((queued) => hospitality_rfid.run_batch(queued, __("Issue Staff Card")));
							},
						});
						d.show();
					});
				},
				__("Cards")
			);
		}

		frm.set_intro(
			__("Run the RFID agent on the PC this encoder is plugged into, with <code>[encoder] name = {0}</code> in config.ini.", [frappe.utils.escape_html(frm.doc.name)])
		);
	},
});
