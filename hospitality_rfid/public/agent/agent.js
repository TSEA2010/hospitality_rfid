/* Booking agent portal: search availability, send booking requests, track them. */
(function () {
	"use strict";
	const API = "hospitality_rfid.api.agent_portal.";
	const $ = (s, r) => (r || document).querySelector(s);
	const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
	const main = $("#ag-main");
	const S = { ctx: null, search: null };
	const esc = (v) => (v == null ? "" : String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]));
	const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
	const badge = (s, l) => `<span class="badge b-${slug(s)}">${esc(l || s)}</span>`;
	const money = (v) => (S.ctx && S.ctx.currency ? S.ctx.currency + " " : "") + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	const fdate = (s) => (s ? new Date(String(s).slice(0, 10) + "T00:00:00").toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" }) : "");
	const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

	async function api(method, args) {
		const res = await fetch("/api/method/" + API + method, {
			method: "POST", credentials: "same-origin",
			headers: { "Content-Type": "application/json", Accept: "application/json", "X-Frappe-CSRF-Token": window.frappe.csrf_token || "" },
			body: JSON.stringify(args || {}),
		});
		let data = {};
		try { data = await res.json(); } catch (e) {}
		if (!res.ok || data.exc_type) {
			let msg = data.exc_type || "Request failed";
			try { msg = JSON.parse(data._server_messages).map((m) => { const d = document.createElement("div"); d.innerHTML = JSON.parse(m).message; return d.textContent; }).join("\n"); } catch (e) {}
			toast(msg, "err");
			throw new Error(msg);
		}
		return data.message;
	}
	function toast(t, k) { const el = document.createElement("div"); el.className = "toast " + (k || ""); el.textContent = t; $("#fo-toasts").appendChild(el); setTimeout(() => el.remove(), 5000); }

	function modal(title, body, okLabel, onOk) {
		const ov = document.createElement("div");
		ov.className = "fo-overlay";
		ov.innerHTML = `<div class="fo-modal wide"><div class="fo-modal-h"><h3>${esc(title)}</h3><button data-x>×</button></div>
			<div class="fo-modal-b">${body}</div><div class="fo-modal-f"><button class="fo-btn" data-x>Cancel</button><button class="fo-btn fo-btn-primary" data-ok>${esc(okLabel)}</button></div></div>`;
		$$("[data-x]", ov).forEach((b) => (b.onclick = () => ov.remove()));
		$("[data-ok]", ov).onclick = async (e) => { e.target.disabled = true; try { if ((await onOk(ov)) !== false) ov.remove(); } catch (er) {} e.target.disabled = false; };
		$("#fo-modal-root").appendChild(ov);
		return ov;
	}

	function shell(active) {
		main.innerHTML = `
			<div class="page-head"><div><h1>${active === "book" ? "New booking" : "My bookings"}</h1>
				<div class="sub">${esc(S.ctx.agent.agent_name)} · commission ${Number(S.ctx.agent.commission_percent || 0)}%</div></div>
				<div class="actions"><div class="chips"><button class="chip ${active === "book" ? "on" : ""}" data-tab="book">New booking</button>
				<button class="chip ${active === "mine" ? "on" : ""}" data-tab="mine">My bookings</button></div></div></div>
			<div id="ag-body"></div>`;
		$$("[data-tab]").forEach((b) => (b.onclick = () => (b.dataset.tab === "book" ? book() : mine())));
	}

	// ------------------------------------------------------------------ new booking
	function book() {
		shell("book");
		const t = S.ctx.today;
		const q = S.search || { arrival_date: t, departure_date: addDays(t, 1), adults: 2, children: 0 };
		$("#ag-body").innerHTML = `
			<div class="card"><div class="card-b"><div class="form" style="grid-template-columns:repeat(5,minmax(0,1fr));align-items:end">
				<div class="field"><label>Arrival</label><input type="date" name="arrival_date" min="${t}" value="${q.arrival_date}"></div>
				<div class="field"><label>Departure</label><input type="date" name="departure_date" min="${addDays(t, 1)}" value="${q.departure_date}"></div>
				<div class="field"><label>Adults</label><input type="number" name="adults" min="1" value="${q.adults}"></div>
				<div class="field"><label>Children</label><input type="number" name="children" min="0" value="${q.children}"></div>
				<div class="field"><button class="fo-btn fo-btn-accent" id="ag-search" style="width:100%;justify-content:center;height:36px">Check availability</button></div>
			</div></div></div>
			<div id="ag-results" class="mt"></div>`;
		const read = () => Object.fromEntries($$("#ag-body .form input").map((i) => [i.name, i.value]));
		$("[name=arrival_date]").onchange = (e) => { const d = $("[name=departure_date]"); if (d.value <= e.target.value) d.value = addDays(e.target.value, 1); };
		$("#ag-search").onclick = () => search(read());
		if (S.search) search(S.search);
	}

	async function search(q) {
		S.search = q;
		const box = $("#ag-results");
		box.innerHTML = `<div class="fo-loading"><span class="spin"></span></div>`;
		let r;
		try { r = await api("search", q); } catch (e) { box.innerHTML = ""; return; }
		if (!r.room_types.length) { box.innerHTML = `<div class="card"><div class="empty">No rooms available for ${fdate(q.arrival_date)} → ${fdate(q.departure_date)}. Try other dates.</div></div>`; return; }
		box.innerHTML = `<div class="muted" style="margin-bottom:8px">${r.nights} night${r.nights === 1 ? "" : "s"} · ${fdate(q.arrival_date)} → ${fdate(q.departure_date)}</div>` + r.room_types.map((rt, i) => `
			<div class="card mt" data-rt="${i}"><div class="rt-card">
				<div><h3>${esc(rt.room_type)}</h3>
					<div class="muted">${rt.available} room${rt.available === 1 ? "" : "s"} free · up to ${rt.max_adults || "-"} adults${rt.max_children ? `, ${rt.max_children} children` : ""}</div>
					${rt.description ? `<div style="margin-top:6px">${esc(rt.description)}</div>` : ""}
					${rt.options.map((o, j) => `<label class="board-opt ${j === 0 ? "on" : ""}"><input type="radio" name="b${i}" value="${j}" ${j === 0 ? "checked" : ""}>
						<span><b>${esc(o.board_type || "Room only rate")}</b></span>
						<span class="p">${o.nightly_rate > 0 ? `<b>${money(o.total)}</b><small>${money(o.nightly_rate)}/night · your commission ${money(o.commission)}</small>` : `<b>Rate on request</b><small>the hotel will confirm the price</small>`}</span></label>`).join("")}
				</div>
				<div style="align-self:end"><button class="fo-btn fo-btn-primary" data-book="${i}">Book ${esc(rt.room_type)}</button></div>
			</div></div>`).join("");
		$$(".board-opt", box).forEach((l) => l.addEventListener("change", () => { $$(".board-opt", l.closest(".card")).forEach((x) => x.classList.remove("on")); l.classList.add("on"); }));
		$$("[data-book]", box).forEach((b) => (b.onclick = () => {
			const rt = r.room_types[+b.dataset.book];
			const opt = rt.options[+$(`input[name=b${b.dataset.book}]:checked`, box).value];
			guestForm(q, rt, opt, r.nights);
		}));
	}

	function guestForm(q, rt, opt, nights) {
		modal(`Book ${rt.room_type}${opt.board_type ? " · " + opt.board_type : ""}`, `
			<div class="alert alert-info">${fdate(q.arrival_date)} → ${fdate(q.departure_date)} · ${nights} night${nights === 1 ? "" : "s"} · <b>${money(opt.total)}</b> (guest pays the hotel) · your commission ${money(opt.commission)}</div>
			<div class="form">
				<div class="field full"><label>Guest full name *</label><input name="guest_name"></div>
				<div class="field"><label>Guest phone</label><input name="guest_phone"></div>
				<div class="field"><label>Guest email</label><input name="guest_email" type="email"></div>
				<div class="field"><label>ID type</label><select name="identification_type"><option></option><option>National ID</option><option>Passport</option><option>Driver License</option></select></div>
				<div class="field"><label>ID number</label><input name="identification_no"></div>
				<div class="field"><label>Your reference</label><input name="agent_reference" placeholder="Voucher / booking no."></div>
				<div class="field full"><label>Special requests</label><textarea name="special_requests"></textarea></div>
			</div>
			<p class="muted" style="margin:10px 0 0">The hotel confirms the booking and assigns the room. You'll see the status under My bookings.</p>`,
			"Send booking request",
			async (ov) => {
				const v = Object.fromEntries($$("input, select, textarea", ov).map((i) => [i.name, i.value]));
				if (!v.guest_name.trim()) { toast("Guest name is required", "err"); return false; }
				const out = await api("create_request", { data: Object.assign(v, q, { room_type: rt.room_type, board_type: opt.board_type }) });
				toast(`Request ${out.name} sent – the hotel will confirm it`, "ok");
				mine();
			});
	}

	// ------------------------------------------------------------------ my bookings
	async function mine() {
		shell("mine");
		const rows = await api("my_requests");
		const totals = rows.filter((r) => r.status === "Approved").reduce((a, r) => a + r.commission, 0);
		$("#ag-body").innerHTML = `<div class="stats">
			<div class="stat"><div class="l">Pending</div><div class="v">${rows.filter((r) => r.status === "Pending").length}</div></div>
			<div class="stat"><div class="l">Confirmed</div><div class="v">${rows.filter((r) => r.status === "Approved").length}</div></div>
			<div class="stat accent"><div class="l">Commission (confirmed)</div><div class="v" style="font-size:20px">${money(totals)}</div></div></div>
			<div class="card"><div class="card-b flush" style="overflow:auto">${rows.length ? `<table class="t"><thead><tr><th>Request</th><th>Guest</th><th>Stay</th><th>Room</th><th class="num">Total</th><th class="num">Commission</th><th>Status</th><th></th></tr></thead><tbody>
			${rows.map((r) => `<tr><td>${esc(r.name)}${r.agent_reference ? `<div class="muted">${esc(r.agent_reference)}</div>` : ""}</td>
				<td><b>${esc(r.guest_name)}</b></td>
				<td class="nowrap">${fdate(r.arrival_date)} → ${fdate(r.departure_date)}<div class="muted">${r.nights} night${r.nights === 1 ? "" : "s"}</div></td>
				<td>${esc(r.room_type)}${r.board_type ? `<div class="muted">${esc(r.board_type)}</div>` : ""}${r.room ? `<div class="muted">Room ${esc(r.room)}</div>` : ""}</td>
				<td class="num">${money(r.total_amount)}</td><td class="num">${money(r.commission)}</td>
				<td>${badge(r.status === "Approved" ? "Confirmed" : r.status === "Declined" ? "Cancelled" : r.status, r.status === "Approved" ? "Confirmed" : r.status)}
					${r.reservation ? `<div class="muted">${esc(r.reservation)}${r.reservation_status ? " · " + esc(r.reservation_status) : ""}</div>` : ""}
					${r.decline_reason ? `<div class="muted">${esc(r.decline_reason)}</div>` : ""}</td>
				<td>${r.status === "Pending" ? `<button class="fo-btn fo-btn-sm fo-btn-danger" data-cancel="${esc(r.name)}">Cancel</button>` : ""}</td></tr>`).join("")}
			</tbody></table>` : `<div class="empty">No bookings yet</div>`}</div></div>`;
		$$("[data-cancel]").forEach((b) => (b.onclick = async () => {
			if (!confirm("Cancel this booking request?")) return;
			await api("cancel_request", { name: b.dataset.cancel });
			toast("Request cancelled", "ok");
			mine();
		}));
	}

	(async function start() {
		try { S.ctx = await api("get_agent"); } catch (e) { main.innerHTML = `<div class="alert alert-err">${esc(e.message)}</div>`; return; }
		book();
	})();
})();
