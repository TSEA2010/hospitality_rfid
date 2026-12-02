// RFID key cards on Hotel Reservation (adds to hospitality_core's own form script).
(function () {
	const esc = (v) => frappe.utils.escape_html(v == null ? "" : String(v));
	const GROUP = __("Key Cards");
	const STATUS_COLOR = { Active: "green", "Checked Out": "gray", Revoked: "red", Lost: "orange", Erased: "gray", Expired: "gray" };

	function is_supervisor() {
		return (
			frappe.user_roles.includes("Frontdesk Supervisor") ||
			frappe.user_roles.includes("System Manager") ||
			frappe.session.user === "Administrator"
		);
	}

	function render_cards(frm, ctx) {
		const field = frm.get_field("rfid_key_cards_html");
		if (!field) return;
		const cards = ctx.cards || [];
		if (!cards.length) {
			field.$wrapper.html(`<p class="text-muted small">${__("No key cards issued yet.")}</p>`);
			return;
		}
		const rows = cards
			.map((c) => {
				let actions = "";
				if (c.status === "Active") {
					actions += `<button class="btn btn-xs btn-default rfid-lost" data-card="${esc(c.name)}">${__("Lost")}</button> `;
					if (is_supervisor())
						actions += `<button class="btn btn-xs btn-default rfid-revoke" data-card="${esc(c.name)}">${__("Revoke")}</button>`;
				}
				const stale = hospitality_rfid.is_stale(c, ctx)
						? ` <span class="indicator-pill orange" title="${__("Expiry differs from departure date")}">${__("old dates")}</span>`
						: "";
				return `<tr>
					<td><a href="/app/room-key-card/${esc(c.name)}">${esc(c.name)}</a></td>
					<td><code>${esc(c.card_uid)}</code></td>
					<td>${esc(c.room)}</td>
					<td><span class="indicator-pill ${STATUS_COLOR[c.status] || "gray"}">${esc(__(c.status))}</span></td>
					<td>${esc(frappe.datetime.str_to_user(c.valid_to))}${stale}</td>
					<td>${esc(c.revoke_reason || "")}</td>
					<td>${actions}</td></tr>`;
			})
			.join("");
		field.$wrapper.html(`
			<table class="table table-sm table-bordered small">
				<thead><tr><th>${__("Card")}</th><th>${__("UID")}</th><th>${__("Room")}</th><th>${__("Status")}</th>
				<th>${__("Valid Until")}</th><th>${__("Note")}</th><th></th></tr></thead>
				<tbody>${rows}</tbody></table>`);

		field.$wrapper.find(".rfid-lost").on("click", function () {
			const card = $(this).attr("data-card");
			frappe.prompt(
				{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason / note") },
				(v) =>
					hospitality_rfid.call("report_lost", { key_card: card, reason: v.reason }).then(() => {
						frappe.show_alert({ message: __("Card marked lost"), indicator: "orange" });
						hospitality_rfid.get_ctx(frm.doc.name).then((fresh) =>
							hospitality_rfid.issue_dialog(frm, fresh, "new", {
								note: __("Issue replacement cards now – this makes the lock reject the lost card. Give the guest new cards for <b>all</b> keys they hold."),
							})
						);
					}),
				__("Report Lost Card"),
				__("Mark Lost")
			);
		});
		field.$wrapper.find(".rfid-revoke").on("click", function () {
			const card = $(this).attr("data-card");
			frappe.prompt(
				{ fieldname: "reason", fieldtype: "Small Text", label: __("Reason"), reqd: 1 },
				(v) => hospitality_rfid.call("revoke_card", { key_card: card, reason: v.reason }).then(() => frm.reload_doc()),
				__("Revoke Card"),
				__("Revoke")
			);
		});
	}

	function add_buttons(frm, ctx) {
		const checked_in = frm.doc.status === "Checked In";
		const active = (ctx.cards || []).filter((c) => c.status === "Active");
		if (checked_in) {
			frm.add_custom_button(__("Issue New Key"), () => hospitality_rfid.issue_dialog(frm, ctx, "new"), GROUP);
			frm.add_custom_button(__("Duplicate Key"), () => hospitality_rfid.issue_dialog(frm, ctx, "duplicate"), GROUP);
			if (active.some((c) => hospitality_rfid.is_stale(c, ctx))) {
				frm.add_custom_button(__("Re-encode for New Dates"), () => hospitality_rfid.issue_dialog(frm, ctx, "reencode"), GROUP);
			}
		}
		frm.add_custom_button(__("Read Card"), () => hospitality_rfid.read_card(ctx), GROUP);
		frm.add_custom_button(__("Erase / Return Card"), () => hospitality_rfid.erase_card(ctx).then(() => frm.reload_doc()), GROUP);
	}

	function maybe_prompt(frm, ctx, prev) {
		if (!prev || frm.doc.status !== "Checked In") return;
		const has_active = (ctx.cards || []).some((c) => c.status === "Active" && c.room === frm.doc.room);
		if (has_active) return;
		if (prev.status === "Reserved" && ctx.auto_prompt_on_check_in) {
			hospitality_rfid.issue_dialog(frm, ctx, "new");
		} else if (prev.room && prev.room !== frm.doc.room && ctx.prompt_on_room_move) {
			hospitality_rfid.issue_dialog(frm, ctx, "new", {
				note: __("Guest moved from {0} to {1}. Old cards were deactivated – collect and erase them.", [prev.room, frm.doc.room]),
			});
		}
	}

	frappe.ui.form.on("Hotel Reservation", {
		refresh(frm) {
			if (frm.is_new() || typeof hospitality_rfid === "undefined" || !hospitality_rfid.get_ctx) return;
			const prev = frm.__rfid_prev;
			frm.__rfid_prev = { status: frm.doc.status, room: frm.doc.room, name: frm.doc.name };
			const same_doc = prev && prev.name === frm.doc.name;

			hospitality_rfid.get_ctx(frm.doc.name).then((ctx) => {
				if (!ctx || !ctx.enabled) {
					frm.toggle_display("rfid_key_cards_section", false);
					return;
				}
				render_cards(frm, ctx);
				add_buttons(frm, ctx);
				if (same_doc) maybe_prompt(frm, ctx, prev);
			});
		},
	});
})();

// ---------------------------------------------------------------- Board Type (board-based pricing)
(function () {
	const CORE_RATE = "hospitality_core.hospitality_core.api.reservation.get_room_rate";
	const cache = {};

	// hospitality_core's rate preview doesn't know about boards: add the board to its call
	// (the server method is overridden by hospitality_rfid.pricing.get_room_rate).
	if (!frappe.__hospitality_board_call) {
		const original_call = frappe.call;
		frappe.call = function (opts) {
			try {
				if (opts && typeof opts === "object" && opts.method === CORE_RATE && window.cur_frm && cur_frm.doctype === "Hotel Reservation") {
					opts.args = Object.assign({}, opts.args, { board_type: cur_frm.doc.board_type || null });
				}
			} catch (e) {}
			return original_call.apply(this, arguments);
		};
		frappe.__hospitality_board_call = true;
	}

	function apply(frm, opts) {
		const fmt = (v) => format_currency(v, frappe.defaults.get_default("currency"));
		frm.toggle_reqd("board_type", opts.length > 0 && (frm.is_new() || frm.__board_room_type_changed));
		frm.set_df_property(
			"board_type",
			"description",
			!frm.doc.room_type
				? __("Choose a Room Type first.")
				: opts.length
				? opts.map((o) => `${frappe.utils.escape_html(o.board_type)}: <b>${fmt(o.rate)}</b>`).join(" · ")
				: __("This room type has no board rates – the default rate applies.")
		);
		if (frm.doc.board_type && !opts.some((o) => o.board_type === frm.doc.board_type)) {
			frm.set_value("board_type", null);
		}
		return opts;
	}

	function load_boards(frm) {
		const rt = frm.doc.room_type;
		if (!rt) return Promise.resolve(apply(frm, []));
		if (cache[rt]) return Promise.resolve(apply(frm, cache[rt]));
		return frappe
			.call({ method: "hospitality_rfid.pricing.get_board_options", args: { room_type: rt } })
			.then((r) => apply(frm, (cache[rt] = r.message || [])));
	}

	frappe.ui.form.on("Hotel Reservation", {
		setup(frm) {
			frm.set_query("board_type", () => ({
				filters: { name: ["in", (cache[frm.doc.room_type] || []).map((o) => o.board_type).concat(["__none__"])] },
			}));
		},
		onload(frm) {
			load_boards(frm);
		},
		refresh(frm) {
			frm.__board_room_type_changed = false;
			load_boards(frm);
		},
		room_type(frm) {
			frm.__board_room_type_changed = true;
			load_boards(frm).then(() => frm.trigger("rate_plan")); // re-renders the core rate preview
		},
		board_type(frm) {
			frm.trigger("rate_plan");
		},
	});
})();
