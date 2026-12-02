// Shared front-desk helpers for RFID key cards (loaded on every desk page).
frappe.provide("hospitality_rfid");

(function () {
	const API = "hospitality_rfid.api.keycards.";
	const STORE_KEY = "hospitality_rfid.encoder";
	const DONE = ["Completed", "Failed", "Cancelled"];
	const esc = (v) => frappe.utils.escape_html(v == null ? "" : String(v));

	hospitality_rfid.call = function (method, args) {
		return frappe.call({ method: API + method, args: args || {} }).then((r) => r.message);
	};

	hospitality_rfid.get_ctx = function (reservation) {
		return hospitality_rfid.call("get_ui_context", { reservation: reservation || null });
	};

	hospitality_rfid.saved_encoder = function (ctx) {
		let saved = null;
		try {
			saved = localStorage.getItem(STORE_KEY);
		} catch (e) {}
		const names = (ctx.encoders || []).map((e) => e.name);
		if (saved && names.includes(saved)) return saved;
		const online = (ctx.encoders || []).find((e) => e.status === "Online");
		return online ? online.name : names[0] || null;
	};

	hospitality_rfid.remember_encoder = function (name) {
		try {
			localStorage.setItem(STORE_KEY, name);
		} catch (e) {}
	};

	hospitality_rfid.encoder_field = function (ctx) {
		return {
			fieldname: "encoder",
			fieldtype: "Link",
			label: __("Encoder"),
			options: "RFID Encoder",
			reqd: 1,
			default: hospitality_rfid.saved_encoder(ctx),
			get_query: () => ({ filters: { enabled: 1 } }),
			description: __("The card encoder at this desk. Remembered on this computer."),
		};
	};

	hospitality_rfid.warn_if_offline = function (ctx, encoder) {
		const e = (ctx.encoders || []).find((x) => x.name === encoder);
		if (e && e.status !== "Online") {
			frappe.show_alert(
				{ message: __("Encoder {0} looks offline – is the agent running on that PC?", [encoder]), indicator: "orange" },
				8
			);
		}
	};

	// Card expiry no longer matches the stay: expires too early, or (while the
	// departure is still ahead) stays valid past it.
	hospitality_rfid.is_stale = function (card, ctx) {
		if (card.status !== "Active" || !card.valid_to || !ctx.expected_valid_to) return false;
		if (card.valid_to < ctx.expected_valid_to) return true;
		return card.valid_to > ctx.expected_valid_to && ctx.expected_valid_to > (ctx.now || "");
	};

	// ------------------------------------------------------------------ progress dialog

	hospitality_rfid.run_batch = function (queued, title) {
		return new Promise((resolve) => {
			const state = {}; // job -> summary
			queued.jobs.forEach((j, i) => (state[j] = { job: j, status: "Queued", card_seq: i + 1, total_cards: queued.jobs.length }));
			let message = __("Waiting for the encoder to pick up the job…");
			let finished = false;

			const d = new frappe.ui.Dialog({
				title: title || __("Encoding"),
				fields: [{ fieldtype: "HTML", fieldname: "body" }],
				primary_action_label: __("Cancel Remaining"),
				primary_action: () => {
					hospitality_rfid.call("cancel_batch", { batch_id: queued.batch_id }).then(() => refresh_poll());
				},
			});

			const icon = (s) =>
				({ Queued: "⏳", Processing: "📡", Completed: "✅", Failed: "❌", Cancelled: "⛔" })[s] || "•";

			const render = () => {
				const rows = Object.values(state)
					.sort((a, b) => a.card_seq - b.card_seq)
					.map((s) => {
						let detail = "";
						if (s.card_uid) detail += `<code>${esc(s.card_uid)}</code> `;
						if (s.key_card) detail += `<a href="/app/room-key-card/${esc(s.key_card)}" target="_blank">${esc(s.key_card)}</a>`;
						if (s.error) detail += `<div class="text-danger small">${esc(s.error)}</div>`;
						return `<tr><td style="width:2em">${icon(s.status)}</td>
							<td>${__("Card {0} of {1}", [s.card_seq, s.total_cards])}</td>
							<td>${esc(__(s.status))}</td><td>${detail}</td></tr>`;
					})
					.join("");
				d.fields_dict.body.$wrapper.html(`
					<div class="alert alert-info" style="font-size:1.05em">${esc(message)}</div>
					<table class="table table-sm table-bordered"><tbody>${rows}</tbody></table>`);
			};

			const all_done = () => Object.values(state).every((s) => DONE.includes(s.status));

			const finish = () => {
				if (finished) return;
				finished = true;
				frappe.realtime.off("rfid_job_update", handler);
				clearInterval(poller);
				const list = Object.values(state);
				const ok = list.filter((s) => s.status === "Completed").length;
				message = ok === list.length ? __("Done.") : __("{0} of {1} completed.", [ok, list.length]);
				d.set_primary_action(__("Close"), () => d.hide());
				render();
				resolve(list);
			};

			const apply = (data) => {
				if (!data || !state[data.job]) return;
				Object.assign(state[data.job], data);
				if (data.message) message = data.message;
				render();
				if (all_done()) finish();
			};

			const handler = (data) => apply(data);
			frappe.realtime.on("rfid_job_update", handler);

			// Polling fallback (realtime is often blocked behind proxies)
			const refresh_poll = () =>
				hospitality_rfid.call("get_batch_status", { batch_id: queued.batch_id }).then((rows) => {
					(rows || []).forEach((r) => apply(r));
				});
			const poller = setInterval(refresh_poll, 2500);

			d.onhide = () => {
				if (!finished) {
					frappe.realtime.off("rfid_job_update", handler);
					clearInterval(poller);
					resolve(Object.values(state));
				}
			};
			render();
			d.show();
		});
	};

	// ------------------------------------------------------------------ issue guest cards

	// mode: "new" (cancels older cards), "duplicate" (extra card, keeps others), "reencode" (new dates)
	hospitality_rfid.issue_dialog = function (frm, ctx, mode, opts) {
		opts = opts || {};
		const titles = {
			new: __("Issue New Key Card(s)"),
			duplicate: __("Duplicate Key Card"),
			reencode: __("Re-encode Cards for New Dates"),
		};
		const help = {
			new: __("Cards issued now will make the lock <b>reject all earlier cards</b> for room {0}.", [frm.doc.room]),
			duplicate: __("Adds another card for room {0}. Existing cards keep working.", [frm.doc.room]),
			reencode: __("Place each of the guest's current cards on the encoder in turn. They will be rewritten with the new expiry."),
		};
		const active = (ctx.cards || []).filter((c) => c.status === "Active").length;
		const default_count = mode === "new" ? ctx.default_cards : mode === "reencode" ? Math.max(active, 1) : 1;

		const d = new frappe.ui.Dialog({
			title: titles[mode],
			fields: [
				{ fieldtype: "HTML", options: `<p class="text-muted">${help[mode]}</p>${opts.note ? `<div class="alert alert-warning">${opts.note}</div>` : ""}` },
				hospitality_rfid.encoder_field(ctx),
				{ fieldname: "count", fieldtype: "Int", label: __("Number of Cards"), default: default_count, reqd: 1 },
				{
					fieldname: "valid_to",
					fieldtype: "Datetime",
					label: __("Valid Until"),
					default: ctx.default_valid_to || ctx.expected_valid_to,
					reqd: 1,
				},
			],
			primary_action_label: __("Start Encoding"),
			primary_action: (v) => {
				if (v.count < 1 || v.count > ctx.max_cards) {
					frappe.msgprint(__("Number of cards must be between 1 and {0}", [ctx.max_cards]));
					return;
				}
				hospitality_rfid.remember_encoder(v.encoder);
				hospitality_rfid.warn_if_offline(ctx, v.encoder);
				d.hide();
				hospitality_rfid
					.call("issue_guest_cards", {
						reservation: frm.doc.name,
						encoder: v.encoder,
						count: v.count,
						valid_to: v.valid_to,
						override_previous: mode === "new" ? 1 : 0,
						reencode: mode === "reencode" ? 1 : 0,
					})
					.then((queued) => hospitality_rfid.run_batch(queued, titles[mode]))
					.then(() => frm.reload_doc());
			},
		});
		d.show();
	};

	// ------------------------------------------------------------------ read / erase

	hospitality_rfid.ask_encoder = function (ctx, title) {
		return new Promise((resolve) => {
			const enc = hospitality_rfid.saved_encoder(ctx);
			const d = new frappe.ui.Dialog({
				title: title,
				fields: [hospitality_rfid.encoder_field(ctx)],
				primary_action_label: __("Go"),
				primary_action: (v) => {
					hospitality_rfid.remember_encoder(v.encoder);
					hospitality_rfid.warn_if_offline(ctx, v.encoder);
					d.hide();
					resolve(v.encoder);
				},
			});
			if (enc) d.set_value("encoder", enc);
			d.show();
		});
	};

	hospitality_rfid.show_card_info = function (info) {
		if (!info || !info.uid) {
			frappe.msgprint(__("No card data returned."));
			return;
		}
		const look = info.lookup || info;
		const raw = info.decoded || {};
		let html = `<table class="table table-sm table-bordered"><tbody>
			<tr><th>${__("UID")}</th><td><code>${esc(info.uid)}</code></td></tr>`;
		if (!look.known) {
			html += `<tr><td colspan="2" class="text-warning">${__("This card is not registered in ERPNext.")}</td></tr>`;
		} else {
			const valid = look.is_valid
				? `<span class="indicator-pill green">${__("Valid")}</span>`
				: `<span class="indicator-pill red">${__("Not valid")}</span>`;
			html += `
				<tr><th>${__("Key Card")}</th><td><a href="/app/room-key-card/${esc(look.key_card)}">${esc(look.key_card)}</a> ${valid}</td></tr>
				<tr><th>${__("Status")}</th><td>${esc(look.status)} (${esc(look.card_type)})</td></tr>
				<tr><th>${__("Room")}</th><td>${esc(look.room)}</td></tr>
				<tr><th>${__("Guest / Holder")}</th><td>${esc(look.guest || look.holder_name)}</td></tr>
				<tr><th>${__("Reservation")}</th><td>${look.reservation ? `<a href="/app/hotel-reservation/${esc(look.reservation)}">${esc(look.reservation)}</a> (${esc(look.reservation_status)})` : ""}</td></tr>
				<tr><th>${__("Valid")}</th><td>${esc(look.valid_from)} → ${esc(look.valid_to)}</td></tr>`;
		}
		if (Object.keys(raw).length) {
			html += `<tr><th>${__("Data on card")}</th><td><pre class="small" style="margin:0">${esc(JSON.stringify(raw, null, 1))}</pre></td></tr>`;
		}
		html += "</tbody></table>";
		frappe.msgprint({ title: __("Card Details"), message: html, wide: true });
	};

	hospitality_rfid.read_card = function (ctx) {
		return hospitality_rfid
			.ask_encoder(ctx, __("Read Card"))
			.then((encoder) => hospitality_rfid.call("read_card", { encoder }))
			.then((queued) => hospitality_rfid.run_batch(queued, __("Read Card")))
			.then((res) => {
				const r = res && res[0];
				if (r && r.status === "Completed") hospitality_rfid.show_card_info(r.info);
			});
	};

	hospitality_rfid.erase_card = function (ctx) {
		return hospitality_rfid
			.ask_encoder(ctx, __("Erase / Return Card"))
			.then((encoder) => hospitality_rfid.call("erase_card", { encoder }))
			.then((queued) => hospitality_rfid.run_batch(queued, __("Erase Card")));
	};
})();
