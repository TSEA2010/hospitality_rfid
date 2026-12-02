/* Public booking engine (/book). No login. ?agent=CODE credits a booking agent, ?embed=1 for iframes. */
(function () {
	"use strict";
	const API = "/api/method/hospitality_rfid.api.online_booking.";
	const $ = (s, r) => (r || document).querySelector(s);
	const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
	const main = $("#bk-main");
	const params = new URLSearchParams(location.search);
	const AGENT = params.get("agent") || "";
	const S = { cfg: null, q: null, results: null, pick: null };

	const esc = (v) => (v == null ? "" : String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]));
	const money = (v) => (S.cfg && S.cfg.currency ? S.cfg.currency + " " : "") + Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
	const fdate = (s) => (s ? new Date(String(s).slice(0, 10) + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "");
	const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };

	function toast(t, k) { const el = document.createElement("div"); el.className = "toast " + (k || ""); el.textContent = t; $("#fo-toasts").appendChild(el); setTimeout(() => el.remove(), 6000); }

	async function api(method, args) {
		const res = await fetch(API + method, {
			method: "POST", credentials: "same-origin",
			headers: { "Content-Type": "application/json", Accept: "application/json", "X-Frappe-CSRF-Token": window.frappe.csrf_token || "" },
			body: JSON.stringify(args || {}),
		});
		let data = {};
		try { data = await res.json(); } catch (e) {}
		if (!res.ok || data.exc_type) {
			let msg = res.status === 429 ? "Too many requests – please wait a little and try again." : "Something went wrong. Please try again.";
			try { msg = JSON.parse(data._server_messages).map((m) => { const d = document.createElement("div"); d.innerHTML = JSON.parse(m).message; return d.textContent; }).join("\n"); } catch (e) {}
			toast(msg, "err");
			throw new Error(msg);
		}
		return data.message;
	}

	// tell a parent page (iframe embed) how tall we are
	const resize = () => { try { window.parent && window.parent !== window && window.parent.postMessage({ type: "hotel-booking-height", height: document.body.scrollHeight }, "*"); } catch (e) {} };
	new MutationObserver(resize).observe(document.body, { childList: true, subtree: true });

	function steps(n) {
		return `<div class="steps">${["Dates", "Room", "Your details", "Done"].map((l, i) => `<span class="${i === n ? "on" : ""}">${i + 1}. ${l}</span>${i < 3 ? "<span>›</span>" : ""}`).join("")}</div>`;
	}

	// ------------------------------------------------------------------ step 1+2: search & results
	function searchView() {
		const c = S.cfg, t = c.today;
		const q = S.q || { arrival_date: t, departure_date: addDays(t, 1), adults: 2, children: 0 };
		main.innerHTML = `
			<div class="bk-hero"><h1>${esc(c.title || "Book your stay")}</h1><p>${esc(c.intro || "")}</p>
			${c.agent ? `<span class="bk-agent">Booking with ${esc(c.agent.name)}</span>` : ""}</div>
			${steps(S.results ? 1 : 0)}
			<div class="card"><div class="card-b"><div class="bk-search">
				<div class="field"><label>Check-in</label><input type="date" name="arrival_date" min="${t}" max="${c.last_date}" value="${q.arrival_date}"></div>
				<div class="field"><label>Check-out</label><input type="date" name="departure_date" min="${addDays(t, 1)}" value="${q.departure_date}"></div>
				<div class="field"><label>Adults</label><input type="number" name="adults" min="1" max="10" value="${q.adults}"></div>
				<div class="field"><label>Children</label><input type="number" name="children" min="0" max="10" value="${q.children}"></div>
				<div class="field go"><button class="fo-btn fo-btn-accent" id="bk-go" style="width:100%;justify-content:center;height:38px">Check availability</button></div>
			</div></div></div>
			<div id="bk-res" class="mt"></div>`;
		const F = (n) => $(`[name=${n}]`);
		F("arrival_date").onchange = () => { if (F("departure_date").value <= F("arrival_date").value) F("departure_date").value = addDays(F("arrival_date").value, 1); F("departure_date").min = addDays(F("arrival_date").value, 1); };
		$("#bk-go").onclick = () => run({ arrival_date: F("arrival_date").value, departure_date: F("departure_date").value, adults: F("adults").value, children: F("children").value });
		if (S.results) renderResults();
	}

	async function run(q) {
		S.q = q;
		$("#bk-res").innerHTML = `<div class="fo-loading"><span class="spin"></span></div>`;
		try { S.results = await api("search", q); } catch (e) { $("#bk-res").innerHTML = ""; return; }
		renderResults();
	}

	function renderResults() {
		const r = S.results, q = S.q, show = S.cfg.show_prices;
		const box = $("#bk-res");
		if (!r.room_types.length) { box.innerHTML = `<div class="card"><div class="empty">Sorry, nothing is available for ${fdate(q.arrival_date)} → ${fdate(q.departure_date)} for ${q.adults} adult(s). Please try other dates.</div></div>`; return; }
		box.innerHTML = `<div class="muted" style="margin-bottom:6px">${r.nights} night${r.nights === 1 ? "" : "s"} · ${fdate(q.arrival_date)} → ${fdate(q.departure_date)}</div>` + r.room_types.map((rt, i) => {
			const priced = rt.options.filter((o) => !show || o.nightly_rate > 0);
			return `<div class="card mt"><div class="rt">
				<div><h3>${esc(rt.room_type)}</h3>
					<div class="muted">Up to ${rt.max_adults || "-"} adults${rt.max_children ? ` · ${rt.max_children} child${rt.max_children > 1 ? "ren" : ""}` : ""} · ${rt.available >= 5 ? "available" : `only ${rt.available} left`}</div>
					${rt.description ? `<div class="desc">${esc(rt.description)}</div>` : ""}
					${(priced.length ? priced : rt.options).map((o, j) => `<label class="opt ${j === 0 ? "on" : ""}"><input type="radio" name="o${i}" value="${rt.options.indexOf(o)}" ${j === 0 ? "checked" : ""}>
						<span><b>${esc(o.board_type || "Room only")}</b></span>
						${show ? `<span class="p">${o.nightly_rate > 0 ? `<b>${money(o.nightly_rate)}</b><small>per night</small>` : `<b>On request</b>`}</span>` : ""}</label>`).join("")}
				</div>
				<div class="rt-side">${show ? `<div class="muted">Total for ${r.nights} night${r.nights === 1 ? "" : "s"}</div><div class="tot" id="tot${i}"></div>` : ""}
					<button class="fo-btn fo-btn-primary" data-pick="${i}" style="justify-content:center">Select</button></div>
			</div></div>`;
		}).join("");
		const upd = (i) => {
			const o = r.room_types[i].options[+$(`input[name=o${i}]:checked`).value];
			if (show && $("#tot" + i)) $("#tot" + i).textContent = o.nightly_rate > 0 ? money(o.total) : "On request";
		};
		r.room_types.forEach((_, i) => upd(i));
		$$(".opt", box).forEach((l) => l.addEventListener("change", () => { $$(".opt", l.closest(".card")).forEach((x) => x.classList.remove("on")); l.classList.add("on"); upd(+l.querySelector("input").name.slice(1)); }));
		$$("[data-pick]", box).forEach((b) => (b.onclick = () => {
			const rt = r.room_types[+b.dataset.pick];
			S.pick = { rt, opt: rt.options[+$(`input[name=o${b.dataset.pick}]:checked`).value] };
			detailsView();
		}));
	}

	// ------------------------------------------------------------------ step 3: guest details
	function detailsView() {
		const c = S.cfg, q = S.q, { rt, opt } = S.pick, n = S.results.nights;
		main.innerHTML = `${steps(2)}
			<div class="grid g-side">
				<div class="card"><div class="card-b">
					<h3 style="margin:0 0 12px">Your details</h3>
					<div class="form">
						<div class="field full"><label>Full name *</label><input name="guest_name" autocomplete="name"></div>
						<div class="field"><label>Email${c.require_email ? " *" : ""}</label><input name="guest_email" type="email" autocomplete="email"></div>
						<div class="field"><label>Phone${c.require_phone ? " *" : ""}</label><input name="guest_phone" type="tel" autocomplete="tel" placeholder="+254…"></div>
						<div class="field"><label>ID type</label><select name="identification_type"><option></option><option>National ID</option><option>Passport</option><option>Driver License</option></select></div>
						<div class="field"><label>ID number</label><input name="identification_no"></div>
						${c.agent ? `<div class="field full"><label>Agent reference</label><input name="agent_reference" placeholder="Voucher / booking no."></div>` : ""}
						<div class="field full"><label>Special requests</label><textarea name="special_requests" placeholder="Arrival time, bed preference…"></textarea></div>
						<div class="hp" aria-hidden="true"><label>Website</label><input name="website" tabindex="-1" autocomplete="off"></div>
					</div>
					${c.terms ? `<p class="muted" style="margin:14px 0 0;font-size:12.5px">${esc(c.terms)}</p>` : ""}
				</div></div>
				<div class="card" style="align-self:start"><div class="card-h"><h3>Your stay</h3></div><div class="card-b">
					<dl class="kv"><dt>Room</dt><dd>${esc(rt.room_type)}</dd><dt>Meal plan</dt><dd>${esc(opt.board_type || "Room only")}</dd>
					<dt>Check-in</dt><dd>${fdate(q.arrival_date)}</dd><dt>Check-out</dt><dd>${fdate(q.departure_date)}</dd>
					<dt>Guests</dt><dd>${q.adults} adult(s)${+q.children ? `, ${q.children} child(ren)` : ""}</dd>
					${c.show_prices ? `<dt>Total</dt><dd style="font-size:18px">${opt.nightly_rate > 0 ? money(opt.total) : "On request"}</dd><dt></dt><dd class="muted" style="font-weight:400">${n} night(s), pay at the hotel</dd>` : ""}</dl>
				</div>
				<div class="fo-modal-f" style="border-radius:0 0 10px 10px"><button class="fo-btn" id="bk-back">Back</button><button class="fo-btn fo-btn-accent" id="bk-send">Send booking request</button></div></div>
			</div>`;
		$("#bk-back").onclick = searchView;
		$("#bk-send").onclick = async (e) => {
			const v = Object.fromEntries($$("input, select, textarea", main).map((i) => [i.name, i.value.trim()]));
			if (!v.guest_name) return toast("Please enter your name", "err");
			if (c.require_email && !/^\S+@\S+\.\S+$/.test(v.guest_email)) return toast("Please enter a valid email", "err");
			if (c.require_phone && v.guest_phone.replace(/\D/g, "").length < 7) return toast("Please enter a valid phone number", "err");
			e.target.disabled = true;
			try {
				const out = await api("submit", { data: Object.assign({}, v, q, { room_type: rt.room_type, board_type: opt.board_type }), agent: AGENT || null });
				doneView(out, v);
			} catch (er) { e.target.disabled = false; }
		};
	}

	function doneView(out, v) {
		main.innerHTML = `${steps(3)}<div class="card"><div class="done">
			<div style="font-size:40px">✓</div><h2 style="margin:6px 0">Request sent</h2>
			<div class="muted">Your reference</div><div class="ref">${esc(out.name)}</div>
			<p>We'll confirm your booking ${v.guest_email ? "by email" : "by phone"} shortly.${out.total ? ` Total ${money(out.total)}, payable at the hotel.` : ""}</p>
			<button class="fo-btn" id="bk-again">Make another booking</button></div></div>`;
		$("#bk-again").onclick = () => { S.results = null; S.pick = null; searchView(); };
	}

	// ------------------------------------------------------------------ check my booking
	function lookupModal() {
		const ov = document.createElement("div");
		ov.className = "fo-overlay";
		ov.innerHTML = `<div class="fo-modal"><div class="fo-modal-h"><h3>Check my booking</h3><button data-x>×</button></div>
			<div class="fo-modal-b"><div class="form"><div class="field full"><label>Reference</label><input name="reference" placeholder="ABR-2026-00012"></div>
			<div class="field full"><label>Email used</label><input name="email" type="email"></div></div><div id="lk-out" class="mt"></div></div>
			<div class="fo-modal-f"><button class="fo-btn" data-x>Close</button><button class="fo-btn fo-btn-primary" data-ok>Check</button></div></div>`;
		$$("[data-x]", ov).forEach((b) => (b.onclick = () => ov.remove()));
		$("[data-ok]", ov).onclick = async () => {
			const r = await api("lookup", { reference: $("[name=reference]", ov).value, email: $("[name=email]", ov).value });
			const label = { Pending: "Waiting for confirmation", Approved: "Confirmed", Declined: "Declined", Cancelled: "Cancelled" }[r.status] || r.status;
			$("#lk-out", ov).innerHTML = `<div class="alert ${r.status === "Approved" ? "alert-info" : r.status === "Pending" ? "alert-warn" : "alert-err"}"><b>${esc(label)}</b> · ${esc(r.room_type)}${r.board_type ? " · " + esc(r.board_type) : ""} · ${fdate(r.arrival_date)} → ${fdate(r.departure_date)}${r.decline_reason ? `<div>${esc(r.decline_reason)}</div>` : ""}</div>`;
		};
		$("#fo-modal-root").appendChild(ov);
	}
	const lk = $("#bk-lookup-link");
	if (lk) lk.onclick = (e) => { e.preventDefault(); lookupModal(); };

	(async function start() {
		try { S.cfg = await api("get_config", { agent: AGENT || null }); } catch (e) { main.innerHTML = `<div class="alert alert-err">Booking is unavailable right now.</div>`; return; }
		if (!S.cfg.enabled) { main.innerHTML = `<div class="card"><div class="empty">Online booking is currently closed. Please contact us directly.</div></div>`; return; }
		if (AGENT && !S.cfg.agent) toast("This agent link is not active – you can still book directly.");
		searchView();
	})();
})();
