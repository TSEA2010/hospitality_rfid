/* Front Office console – single-page app over hospitality_core + hospitality_rfid.
 * No build step: plain ES2017. Routes are hash based (#/rack, #/res/HR-0001 ...). */
(function () {
	"use strict";

	const FO = "hospitality_rfid.api.front_office.";
	const CON = "hospitality_rfid.api.console.";
	const KC = "hospitality_rfid.api.keycards.";
	const HC = {
		check_in: "hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation.check_in_guest",
		check_out: "hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation.check_out_guest",
		cancel: "hospitality_core.hospitality_core.doctype.hotel_reservation.hotel_reservation.cancel_reservation",
		move: "hospitality_core.hospitality_core.api.room_move.process_room_move",
		void: "hospitality_core.hospitality_core.api.financial_control.void_transaction",
		invoice: "hospitality_core.hospitality_core.api.invoicing.create_invoice_from_folio",
		hk_list: "hospitality_core.hospitality_core.page.housekeeping_view.housekeeping_view.get_room_statuses",
		hk_set: "hospitality_core.hospitality_core.page.housekeeping_view.housekeeping_view.set_room_status",
		tape: "hospitality_core.hospitality_core.page.tape_chart.tape_chart.get_chart_data",
		avail: "hospitality_core.hospitality_core.page.availability_tool.availability_tool.check_availability_counts",
		grp_in: "hospitality_core.hospitality_core.api.group_booking.mass_check_in",
		grp_out: "hospitality_core.hospitality_core.api.group_booking.mass_check_out",
	};

	const $ = (s, r) => (r || document).querySelector(s);
	const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
	const main = $("#fo-main");
	const S = { boot: null, date: null, dash: null };

	// ------------------------------------------------------------------ utils
	const esc = (v) =>
		v == null ? "" : String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
	const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-");
	const badge = (s, label) => `<span class="badge b-${slug(s)}">${esc(label || s)}</span>`;
	const iso = (d) => {
		const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
		return z.toISOString().slice(0, 10);
	};
	const addDays = (s, n) => {
		const d = new Date(s + "T00:00:00");
		d.setDate(d.getDate() + n);
		return iso(d);
	};
	const fdate = (s) => {
		if (!s) return "";
		const d = new Date(String(s).slice(0, 10) + "T00:00:00");
		return d.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
	};
	const fdt = (s) => (s ? new Date(String(s).replace(" ", "T")).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
	const money = (v) => {
		const n = Number(v || 0);
		const s = n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		return (S.boot && S.boot.currency ? S.boot.currency + " " : "") + s;
	};
	const nights = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
	const debounce = (fn, ms) => {
		let t;
		return (...a) => {
			clearTimeout(t);
			t = setTimeout(() => fn(...a), ms);
		};
	};

	function stripHtml(s) {
		const d = document.createElement("div");
		d.innerHTML = s;
		return d.textContent || "";
	}

	// ------------------------------------------------------------------ api
	async function api(method, args, opts) {
		opts = opts || {};
		const res = await fetch("/api/method/" + method, {
			method: "POST",
			credentials: "same-origin",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
				"X-Frappe-CSRF-Token": window.frappe.csrf_token || "",
			},
			body: JSON.stringify(args || {}),
		});
		let data = {};
		try {
			data = await res.json();
		} catch (e) {}
		const msgs = [];
		if (data._server_messages) {
			try {
				JSON.parse(data._server_messages).forEach((m) => {
					try {
						const o = JSON.parse(m);
						msgs.push({ text: stripHtml(o.message || ""), indicator: o.indicator, title: o.title });
					} catch (e) {
						msgs.push({ text: stripHtml(m) });
					}
				});
			} catch (e) {}
		}
		if (!res.ok || data.exc || data.exc_type) {
			if (res.status === 403 && /login|session/i.test(JSON.stringify(data))) {
				location.href = "/login?redirect-to=/front-office" + location.hash;
			}
			const text = msgs.map((m) => m.text).join("\n") || data.exception || data.exc_type || "Request failed (" + res.status + ")";
			const err = new Error(text);
			err.data = data;
			if (!opts.quiet) toast(text, "err", 7000);
			throw err;
		}
		if (msgs.length && !opts.silent) msgs.forEach((m) => toast(m.text, m.indicator === "red" ? "err" : "", 7000));
		return data.message;
	}

	// ------------------------------------------------------------------ ui primitives
	function toast(text, kind, ms) {
		const t = document.createElement("div");
		t.className = "toast " + (kind || "");
		t.textContent = text;
		$("#fo-toasts").appendChild(t);
		setTimeout(() => t.remove(), ms || 3500);
	}

	function modal(opts) {
		// opts: title, body (html), wide, buttons: [{label, cls, action(close, root) -> false to keep open}], onOpen(root)
		return new Promise((resolve) => {
			const ov = document.createElement("div");
			ov.className = "fo-overlay";
			ov.innerHTML = `<div class="fo-modal ${opts.wide ? "wide" : ""}">
				<div class="fo-modal-h"><h3>${esc(opts.title)}</h3><button data-x>×</button></div>
				<div class="fo-modal-b">${opts.body || ""}</div>
				${(opts.buttons || []).length ? `<div class="fo-modal-f">${opts.buttons
					.map((b, i) => `<button class="fo-btn ${b.cls || ""}" data-b="${i}">${esc(b.label)}</button>`)
					.join("")}</div>` : ""}
			</div>`;
			const close = (v) => {
				ov.remove();
				document.removeEventListener("keydown", onKey);
				resolve(v);
			};
			const onKey = (e) => e.key === "Escape" && close(null);
			document.addEventListener("keydown", onKey);
			ov.addEventListener("mousedown", (e) => e.target === ov && close(null));
			$("[data-x]", ov).onclick = () => close(null);
			$$("[data-b]", ov).forEach((btn) => {
				btn.onclick = async () => {
					const b = opts.buttons[+btn.dataset.b];
					if (!b.action) return close(b.value === undefined ? b.label : b.value);
					btn.disabled = true;
					try {
						const r = await b.action(close, ov);
						if (r !== false) close(r === undefined ? true : r);
					} catch (e) {
						/* error already toasted */
					} finally {
						btn.disabled = false;
					}
				};
			});
			$("#fo-modal-root").appendChild(ov);
			if (opts.onOpen) opts.onOpen(ov, close);
			const first = $("input, select, textarea", ov);
			if (first) first.focus();
		});
	}

	function confirmBox(title, text, okLabel, cls) {
		return modal({
			title,
			body: `<p style="margin:0">${text}</p>`,
			buttons: [{ label: "Cancel", value: false }, { label: okLabel || "Confirm", cls: cls || "fo-btn-primary", value: true }],
		});
	}

	// form fields: [{name, label, type, options, value, full, hint, required}]
	function fieldsHtml(fields) {
		return `<div class="form">${fields
			.map((f) => {
				const v = f.value == null ? "" : f.value;
				const cls = "field" + (f.full ? " full" : "") + (f.type === "check" ? " check" : "");
				let input;
				if (f.type === "select") {
					input = `<select name="${f.name}">${(f.options || [])
						.map((o) => {
							const val = typeof o === "object" ? o.value : o;
							const lab = typeof o === "object" ? o.label : o;
							return `<option value="${esc(val)}" ${String(val) === String(v) ? "selected" : ""}>${esc(lab)}</option>`;
						})
						.join("")}</select>`;
				} else if (f.type === "textarea") {
					input = `<textarea name="${f.name}">${esc(v)}</textarea>`;
				} else if (f.type === "check") {
					return `<div class="${cls}"><label><input type="checkbox" name="${f.name}" ${v ? "checked" : ""}> ${esc(f.label)}</label></div>`;
				} else if (f.type === "html") {
					return `<div class="${cls}">${f.html}</div>`;
				} else {
					input = `<input name="${f.name}" type="${f.type || "text"}" value="${esc(v)}" ${f.step ? `step="${f.step}"` : ""} ${f.min != null ? `min="${f.min}"` : ""} ${f.placeholder ? `placeholder="${esc(f.placeholder)}"` : ""} ${f.list ? `list="${f.list}"` : ""}>`;
				}
				return `<div class="${cls}"><label>${esc(f.label)}${f.required ? " *" : ""}</label>${input}${f.hint ? `<div class="hint">${f.hint}</div>` : ""}</div>`;
			})
			.join("")}</div>`;
	}

	function readForm(root) {
		const o = {};
		$$("input[name], select[name], textarea[name]", root).forEach((el) => {
			o[el.name] = el.type === "checkbox" ? (el.checked ? 1 : 0) : el.value;
		});
		return o;
	}

	function formModal(title, fields, submitLabel, onSubmit, extra) {
		return modal(
			Object.assign(
				{
					title,
					body: fieldsHtml(fields),
					buttons: [
						{ label: "Cancel", value: null },
						{
							label: submitLabel || "Save",
							cls: "fo-btn-primary",
							action: async (close, root) => {
								const v = readForm(root);
								for (const f of fields) {
									if (f.required && !v[f.name]) {
										toast((f.label || f.name) + " is required", "err");
										return false;
									}
								}
								return await onSubmit(v, root);
							},
						},
					],
				},
				extra || {}
			)
		);
	}

	function typeahead(input, search, onPick) {
		const wrap = input.parentElement;
		wrap.classList.add("typeahead");
		const box = document.createElement("div");
		box.className = "opts";
		wrap.appendChild(box);
		const run = debounce(async () => {
			const items = await search(input.value);
			box.innerHTML = items.length
				? items.map((it, i) => `<div data-i="${i}">${esc(it.label)} ${it.sub ? `<small>· ${esc(it.sub)}</small>` : ""}</div>`).join("")
				: `<div class="muted">No matches</div>`;
			box.classList.add("open");
			$$("[data-i]", box).forEach((d) => (d.onmousedown = () => {
				box.classList.remove("open");
				onPick(items[+d.dataset.i]);
			}));
		}, 220);
		input.addEventListener("input", run);
		input.addEventListener("focus", run);
		input.addEventListener("blur", () => setTimeout(() => box.classList.remove("open"), 150));
	}

	const table = (cols, rows, opts) => {
		opts = opts || {};
		if (!rows || !rows.length) return `<div class="empty">${esc(opts.empty || "Nothing here")}</div>`;
		return `<table class="t"><thead><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead>
			<tbody>${rows
				.map(
					(r, i) =>
						`<tr class="${opts.click ? "click" : ""} ${opts.rowClass ? opts.rowClass(r) : ""}" data-i="${i}">${cols
							.map((c) => `<td class="${c.num ? "num" : ""} ${c.cls || ""}">${c.render ? c.render(r) : esc(r[c.key])}</td>`)
							.join("")}</tr>`
				)
				.join("")}</tbody></table>`;
	};
	function bindRows(root, rows, fn) {
		$$("tr.click[data-i]", root).forEach((tr) =>
			tr.addEventListener("click", (e) => {
				if (e.target.closest("button, a, input, select")) return;
				fn(rows[+tr.dataset.i], e);
			})
		);
	}

	const go = (hash) => (location.hash = hash);
	S.boards = {};
	const boardsFor = (roomType) => S.boards[roomType] || (S.boot && S.boot.board_rates && S.boot.board_rates[roomType]) || [];
	// always ask the server for the room type's boards (rates may have changed since page load)
	async function fetchBoards(roomType) {
		if (!roomType) return [];
		try {
			S.boards[roomType] = (await api("hospitality_rfid.pricing.get_board_options", { room_type: roomType }, { quiet: true })) || [];
		} catch (e) {}
		return boardsFor(roomType);
	}
	const page = (title, sub, actions) =>
		`<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<div class="sub">${sub}</div>` : ""}</div><div class="actions">${actions || ""}</div></div>`;

	// ------------------------------------------------------------------ shell
	function setActive(route) {
		$$("#fo-nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === route));
		$("#fo-app").classList.remove("nav-open");
	}

	async function refreshCounts() {
		try {
			S.dash = await api(FO + "dashboard", { date: S.date }, { quiet: true, silent: true });
			const st = S.dash.stats;
			$("#cnt-arrivals").textContent = st.arrivals_pending || "";
			$("#cnt-departures").textContent = st.departures_pending || "";
			$("#cnt-inhouse").textContent = st.in_house || "";
			$("#cnt-agentreq").textContent = S.dash.agent_pending || "";
		} catch (e) {}
	}

	function initShell() {
		const d = $("#fo-date");
		d.value = S.date;
		d.onchange = () => {
			S.date = d.value || S.boot.today;
			refreshCounts();
			route();
		};
		const tick = () => ($("#fo-clock").textContent = new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }));
		tick();
		setInterval(tick, 15000);
		$("#fo-burger").onclick = () => $("#fo-app").classList.toggle("nav-open");
		$("#fo-avatar").onclick = (e) => {
			e.stopPropagation();
			$("#fo-user-menu").classList.toggle("open");
		};
		document.addEventListener("click", () => $("#fo-user-menu").classList.remove("open"));
		$("#fo-logout").onclick = async (e) => {
			e.preventDefault();
			await fetch("/api/method/logout", { credentials: "same-origin" });
			location.href = "/login";
		};

		// global search
		const inp = $("#fo-search"),
			box = $("#fo-search-results");
		let items = [],
			hl = -1;
		const open = (it) => {
			box.classList.remove("open");
			inp.value = "";
			if (it.type === "room") roomModal(it.name);
			else if (it.type === "guest") go("#/guest/" + encodeURIComponent(it.name));
			else go("#/res/" + encodeURIComponent(it.name));
		};
		const run = debounce(async () => {
			const q = inp.value.trim();
			if (q.length < 2) return box.classList.remove("open");
			items = await api(FO + "global_search", { txt: q }, { quiet: true });
			hl = -1;
			box.innerHTML = items.length
				? items.map((it, i) => `<a href="#" data-i="${i}"><span>${esc(it.label)}</span><small>${esc(it.type)} · ${esc(it.sub)}</small></a>`).join("")
				: `<div class="empty">No results for “${esc(q)}”</div>`;
			box.classList.add("open");
			$$("a[data-i]", box).forEach((a) => (a.onmousedown = (e) => (e.preventDefault(), open(items[+a.dataset.i]))));
		}, 250);
		inp.addEventListener("input", run);
		inp.addEventListener("blur", () => setTimeout(() => box.classList.remove("open"), 150));
		inp.addEventListener("keydown", (e) => {
			const links = $$("a[data-i]", box);
			if (e.key === "ArrowDown" || e.key === "ArrowUp") {
				e.preventDefault();
				hl = Math.max(0, Math.min(links.length - 1, hl + (e.key === "ArrowDown" ? 1 : -1)));
				links.forEach((l, i) => l.classList.toggle("hl", i === hl));
			} else if (e.key === "Enter" && items.length) {
				open(items[Math.max(hl, 0)]);
			}
		});
		document.addEventListener("keydown", (e) => {
			if (e.key === "/" && !/input|textarea|select/i.test(document.activeElement.tagName)) {
				e.preventDefault();
				inp.focus();
			}
		});
		setInterval(refreshCounts, 60000);
	}

	// ------------------------------------------------------------------ router
	const routes = {};
	async function route() {
		const h = decodeURIComponent((location.hash || "#/dashboard").slice(2));
		const [name, ...rest] = h.split("/");
		const arg = rest.join("/");
		const fn = routes[name] || routes.dashboard;
		setActive(routes[name] ? name : "dashboard");
		main.innerHTML = `<div class="fo-loading"><span class="spin"></span></div>`;
		main.scrollTop = 0;
		try {
			await fn(arg);
		} catch (e) {
			console.error(e);
			main.innerHTML = `<div class="alert alert-err">${esc(e.message || e)}</div>`;
		}
	}

	// ================================================================== DASHBOARD
	routes.dashboard = async function () {
		const d = (S.dash = await api(FO + "dashboard", { date: S.date }));
		const st = d.stats,
			rc = d.room_counts || {};
		const isToday = S.date === S.boot.today;
		main.innerHTML = `
			${page("Dashboard", fdate(S.date) + (isToday ? " · today" : ""), `<a class="fo-btn" href="#/rack">Room Rack</a><a class="fo-btn fo-btn-accent" href="#/new">＋ New Booking</a>`)}
			<div class="stats">
				<div class="stat accent"><div class="l">Occupancy</div><div class="v">${st.occupancy_pct}%</div><div class="bar"><i style="width:${Math.min(100, st.occupancy_pct)}%"></i></div></div>
				<div class="stat"><a href="#/inhouse"><div class="l">In-House</div><div class="v">${st.in_house}</div></a></div>
				<div class="stat"><a href="#/arrivals"><div class="l">Arrivals pending</div><div class="v">${st.arrivals_pending}</div></a></div>
				<div class="stat"><a href="#/departures"><div class="l">Departures pending</div><div class="v">${st.departures_pending}</div></a></div>
				<div class="stat"><div class="l">Available tonight</div><div class="v">${st.available}</div></div>
				<div class="stat"><a href="#/housekeeping"><div class="l">Dirty rooms</div><div class="v" style="color:var(--dirty)">${rc.Dirty || 0}</div></a></div>
				<div class="stat"><a href="#/housekeeping"><div class="l">Out of order</div><div class="v" style="color:var(--ooo)">${rc["Out of Order"] || 0}</div></a></div>
				<div class="stat"><a href="#/maintenance"><div class="l">Open maintenance</div><div class="v">${d.open_maintenance}</div></a></div>
			</div>
			<div class="grid g2">
				<div class="card"><div class="card-h"><h3>Arrivals</h3><div class="right"><a href="#/arrivals" class="fo-btn fo-btn-sm">View all</a></div></div>
					<div class="card-b flush" id="d-arr"></div></div>
				<div class="card"><div class="card-h"><h3>Departures</h3><div class="right"><a href="#/departures" class="fo-btn fo-btn-sm">View all</a></div></div>
					<div class="card-b flush" id="d-dep"></div></div>
			</div>
			<div class="card mt"><div class="card-h"><h3>In-house balances due</h3></div><div class="card-b flush" id="d-bal"></div></div>`;

		const arr = d.arrivals;
		$("#d-arr").innerHTML = table(
			[
				{ label: "Guest", render: (r) => `<b>${esc(r.guest_name)}</b><div class="muted">${esc(r.name)}</div>` },
				{ label: "Room", render: (r) => `${esc(r.room)} <span class="muted">${esc(r.room_type)}</span>` },
				{ label: "Status", render: (r) => badge(r.status) },
				{ label: "", cls: "right", render: (r) => (r.status === "Reserved" && isToday ? `<button class="fo-btn fo-btn-sm fo-btn-ok" data-ci="${esc(r.name)}">Check in</button>` : "") },
			],
			arr,
			{ click: true, empty: "No arrivals" }
		);
		bindRows($("#d-arr"), arr, (r) => go("#/res/" + r.name));
		$$("[data-ci]", main).forEach((b) => (b.onclick = () => doCheckIn(b.dataset.ci, () => routes.dashboard())));

		const dep = d.departures;
		$("#d-dep").innerHTML = table(
			[
				{ label: "Guest", render: (r) => `<b>${esc(r.guest_name)}</b><div class="muted">${esc(r.name)}</div>` },
				{ label: "Room", key: "room" },
				{ label: "Status", render: (r) => badge(r.status === "Checked In" ? "Due Out" : r.status, r.status === "Checked In" ? "Due out" : r.status) },
				{ label: "", cls: "right", render: (r) => (r.status === "Checked In" && isToday ? `<button class="fo-btn fo-btn-sm" data-co="${esc(r.name)}">Check out</button>` : "") },
			],
			dep,
			{ click: true, empty: "No departures" }
		);
		bindRows($("#d-dep"), dep, (r) => go("#/res/" + r.name));
		$$("[data-co]", main).forEach((b) => (b.onclick = () => doCheckOut(b.dataset.co, () => routes.dashboard())));

		$("#d-bal").innerHTML = table(
			[
				{ label: "Guest", render: (r) => esc(r.guest_name) },
				{ label: "Room", key: "room" },
				{ label: "Departs", render: (r) => fdate(r.departure_date) },
				{ label: "Balance", num: true, render: (r) => `<b style="color:var(--ooo)">${money(r.outstanding_balance)}</b>` },
			],
			d.balances_due,
			{ click: true, empty: "No outstanding balances in-house" }
		);
		bindRows($("#d-bal"), d.balances_due, (r) => go("#/res/" + r.reservation));
		refreshCounts();
	};

	// ================================================================== ROOM RACK
	routes.rack = async function () {
		const rooms = await api(FO + "room_rack", { date: S.date });
		const tile = (r) => {
			const cur = r.current,
				arr = r.arrival;
			let st = r.status;
			let tag = r.status;
			if (cur && r.due_out) (st = "Due Out"), (tag = "Due out");
			else if (!cur && arr) (st = "Reserved"), (tag = "Arrival");
			const g = cur || arr;
			return `<div class="room st-${slug(st)}" data-room="${esc(r.name)}">
				<div class="no">${esc(r.name)}<small>${esc(tag)}</small></div>
				<div class="ty">${esc(r.room_type)}${cur && r.status === "Dirty" ? " · dirty" : ""}</div>
				${g ? `<div class="gn">${esc(g.guest_name || g.guest)}</div>
				<div class="ft"><span>→ ${fdate(g.departure_date).slice(0, 6)}</span>${cur && cur.outstanding_balance > 0 ? `<span class="due">${money(cur.outstanding_balance)}</span>` : ""}</div>` : `<div class="gn muted" style="font-weight:500">${r.status === "Available" ? "Vacant · ready" : esc(r.status)}</div>`}
			</div>`;
		};
		const floors = {};
		rooms.forEach((r) => (floors[r.floor || "—"] = floors[r.floor || "—"] || []).push(r));
		const counts = {};
		rooms.forEach((r) => (counts[r.status] = (counts[r.status] || 0) + 1));
		let filter = "all";
		const render = () => {
			const want = (r) =>
				filter === "all" ||
				(filter === "vacant" && !r.current && r.status === "Available") ||
				(filter === "occupied" && r.current) ||
				(filter === "arrivals" && !r.current && r.arrival) ||
				(filter === "dueout" && r.due_out) ||
				(filter === "dirty" && r.status === "Dirty") ||
				(filter === "ooo" && r.status === "Out of Order");
			$("#rack").innerHTML = Object.keys(floors)
				.map((f) => {
					const list = floors[f].filter(want);
					return list.length ? `<div class="floor"><h4>Floor ${esc(f)}</h4><div class="rooms">${list.map(tile).join("")}</div></div>` : "";
				})
				.join("") || `<div class="empty">No rooms match</div>`;
			$$(".room", main).forEach((el) => (el.onclick = () => roomModal(el.dataset.room, rooms.find((x) => x.name === el.dataset.room))));
		};
		main.innerHTML = `${page("Room Rack", `${rooms.length} rooms · ${fdate(S.date)}`, `<div class="legend">
			<span style="--c:var(--ok)">Vacant</span><span style="--c:var(--occ)">Occupied</span><span style="--c:var(--res)">Arrival</span>
			<span style="--c:var(--out)">Due out</span><span style="--c:var(--dirty)">Dirty</span><span style="--c:var(--ooo)">Out of order</span></div>`)}
			<div class="toolbar"><div class="chips" id="rack-f">
				${[["all", "All"], ["vacant", "Vacant"], ["occupied", "Occupied"], ["arrivals", "Arrivals"], ["dueout", "Due out"], ["dirty", "Dirty (" + (counts.Dirty || 0) + ")"], ["ooo", "Out of order"]]
					.map(([k, l]) => `<button class="chip ${k === "all" ? "on" : ""}" data-f="${k}">${l}</button>`)
					.join("")}</div></div>
			<div id="rack"></div>`;
		$$("#rack-f .chip").forEach((c) => (c.onclick = () => {
			$$("#rack-f .chip").forEach((x) => x.classList.remove("on"));
			c.classList.add("on");
			filter = c.dataset.f;
			render();
		}));
		render();
	};

	async function roomModal(room, info) {
		if (!info) {
			const all = await api(FO + "room_rack", { date: S.date });
			info = all.find((r) => r.name === room);
			if (!info) return toast("Room not found", "err");
		}
		const cur = info.current,
			arr = info.arrival;
		const hk = S.boot.room_statuses.filter((s) => s !== "Occupied" && s !== info.status);
		const body = `
			<dl class="kv"><dt>Room</dt><dd>${esc(info.name)} · ${esc(info.room_type)}</dd><dt>Floor</dt><dd>${esc(info.floor || "—")}</dd>
			<dt>Status</dt><dd>${badge(info.status)}</dd>
			${cur ? `<dt>In-house</dt><dd><a href="#/res/${esc(cur.name)}">${esc(cur.guest_name)}</a> · until ${fdate(cur.departure_date)}</dd>
				<dt>Balance</dt><dd>${money(cur.outstanding_balance)}</dd>` : ""}
			${arr ? `<dt>Arriving</dt><dd><a href="#/res/${esc(arr.name)}">${esc(arr.guest_name)}</a> · ${esc(arr.name)}</dd>` : ""}</dl>
			<div class="mt"><div class="muted" style="font-size:12px;margin-bottom:6px">Housekeeping</div><div class="chips">
			${hk.map((s) => `<button class="chip" data-hk="${esc(s)}">Mark ${esc(s === "Available" ? "Clean" : s)}</button>`).join("")}</div></div>`;
		const buttons = [{ label: "Close", value: null }];
		if (cur) buttons.push({ label: "Open stay", cls: "fo-btn-primary", action: () => go("#/res/" + cur.name) });
		else if (arr) buttons.push({ label: "Open arrival", cls: "fo-btn-primary", action: () => go("#/res/" + arr.name) });
		else if (info.status !== "Out of Order") buttons.push({ label: "＋ Book this room", cls: "fo-btn-accent", action: () => go("#/new/" + info.name) });
		modal({
			title: "Room " + info.name,
			body,
			buttons,
			onOpen: (root, close) =>
				$$("[data-hk]", root).forEach((b) => (b.onclick = async () => {
					await api(HC.hk_set, { room: info.name, status: b.dataset.hk });
					toast(`Room ${info.name} → ${b.dataset.hk}`, "ok");
					close();
					route();
				})),
		});
	}

	// ================================================================== RESERVATION LISTS
	function resTable(rows, opts) {
		opts = opts || {};
		const isToday = S.date === S.boot.today;
		return table(
			[
				{ label: "Guest", render: (r) => `<b>${esc(r.guest_name)}</b><div class="muted">${esc(r.name)}${r.company ? " · " + esc(r.company) : ""}${r.group_booking ? " · group " + esc(r.group_booking) : ""}</div>` },
				{ label: "Room", render: (r) => `<b>${esc(r.room)}</b> <span class="muted">${esc(r.room_type)}</span>${r.board_type ? `<div class="muted">${esc(r.board_type)}</div>` : ""}` },
				{ label: "Stay", render: (r) => `<span class="nowrap">${fdate(r.arrival_date)} → ${fdate(r.departure_date)}</span><div class="muted">${r.nights} night${r.nights === 1 ? "" : "s"}</div>` },
				{ label: "Status", render: (r) => badge(r.status) },
				{ label: "Balance", num: true, render: (r) => (r.balance > 0 ? `<b style="color:var(--ooo)">${money(r.balance)}</b>` : `<span class="muted">${money(r.balance)}</span>`) },
				{
					label: "",
					cls: "right nowrap",
					render: (r) =>
						(r.status === "Reserved" && isToday && r.arrival_date <= S.boot.today ? `<button class="fo-btn fo-btn-sm fo-btn-ok" data-ci="${esc(r.name)}">Check in</button>` : "") +
						(r.status === "Checked In" && r.departure_date === S.boot.today ? ` <button class="fo-btn fo-btn-sm" data-co="${esc(r.name)}">Check out</button>` : ""),
				},
			],
			rows,
			{ click: true, empty: opts.empty }
		);
	}
	function bindResTable(root, rows, reload) {
		bindRows(root, rows, (r) => go("#/res/" + r.name));
		$$("[data-ci]", root).forEach((b) => (b.onclick = () => doCheckIn(b.dataset.ci, reload)));
		$$("[data-co]", root).forEach((b) => (b.onclick = () => doCheckOut(b.dataset.co, reload)));
	}

	function listView(view, title, sub, empty) {
		return async function () {
			const rows = await api(FO + "list_reservations", { view, date: S.date, page_length: 500 });
			main.innerHTML = `${page(title, sub(rows), `<button class="fo-btn" onclick="window.print()">Print</button><a class="fo-btn fo-btn-accent" href="#/new">＋ New Booking</a>`)}
				<div class="card"><div class="card-b flush" id="lv"></div></div>`;
			$("#lv").innerHTML = resTable(rows, { empty });
			bindResTable($("#lv"), rows, () => route());
		};
	}
	routes.arrivals = listView("arrivals", "Arrivals", (r) => `${fdate(S.date)} · ${r.filter((x) => x.status === "Reserved").length} pending, ${r.filter((x) => x.status === "Checked In").length} arrived`, "No arrivals for this date");
	routes.departures = listView("departures", "Departures", (r) => `${fdate(S.date)} · ${r.filter((x) => x.status === "Checked In").length} still in-house`, "No departures for this date");
	routes.inhouse = listView("inhouse", "In-House Guests", (r) => `${r.length} guests checked in · ${money(r.reduce((a, x) => a + (x.balance || 0), 0))} outstanding`, "No guests in-house");

	routes.reservations = async function () {
		const q = { status: "", search: "", date_from: "", date_to: "" };
		main.innerHTML = `${page("Reservations", "Search and filter all bookings", `<a class="fo-btn fo-btn-accent" href="#/new">＋ New Booking</a>`)}
			<div class="toolbar">
				<input class="inp" id="r-q" placeholder="Guest, room or reservation no…" style="min-width:260px">
				<select class="inp" id="r-s"><option value="">All statuses</option><option>Reserved</option><option>Checked In</option><option>Checked Out</option><option>Cancelled</option></select>
				<label class="muted">From <input class="inp" type="date" id="r-f"></label>
				<label class="muted">To <input class="inp" type="date" id="r-t"></label>
			</div>
			<div class="card"><div class="card-b flush" id="r-list"></div></div>`;
		const load = async () => {
			const rows = await api(FO + "list_reservations", { view: "all", status: q.status, search: q.search, date_from: q.date_from, date_to: q.date_to, page_length: 200 });
			$("#r-list").innerHTML = resTable(rows, { empty: "No reservations match" });
			bindResTable($("#r-list"), rows, load);
		};
		$("#r-q").oninput = debounce((e) => ((q.search = e.target.value), load()), 300);
		$("#r-s").onchange = (e) => ((q.status = e.target.value), load());
		$("#r-f").onchange = (e) => ((q.date_from = e.target.value), load());
		$("#r-t").onchange = (e) => ((q.date_to = e.target.value), load());
		await load();
	};

	// ================================================================== CHECK-IN / OUT actions
	async function doCheckIn(name, after) {
		const ok = await confirmBox("Check in", `Check in reservation <b>${esc(name)}</b>? The first night is charged to the folio.`, "Check in", "fo-btn-ok");
		if (!ok) return;
		await api(HC.check_in, { name });
		toast("Checked in " + name, "ok");
		refreshCounts();
		if (S.boot.rfid_enabled && S.boot.encoders.length) {
			const res = await api(FO + "get_reservation", { name });
			await issueKeysModal(res, "new", "Guest checked in – issue key cards now.");
		}
		after ? after() : route();
	}

	async function doCheckOut(name, after) {
		const res = await api(FO + "get_reservation", { name });
		const bal = res.folio_info ? res.folio_info.outstanding_balance : 0;
		const active = (res.key_cards || []).filter((c) => c.status === "Active").length;
		const ok = await confirmBox(
			"Check out",
			`Check out <b>${esc(res.guest_info.full_name || res.guest)}</b> from room <b>${esc(res.room)}</b>?
			${bal > 0 ? `<div class="alert alert-err mt">Outstanding balance <b>${money(bal)}</b> – take payment first.</div>` : ""}
			${active ? `<div class="alert alert-warn mt">${active} active key card(s) – collect them and use Erase Card.</div>` : ""}`,
			"Check out"
		);
		if (!ok) return;
		await api(HC.check_out, { name });
		toast("Checked out " + name, "ok");
		refreshCounts();
		after ? after() : route();
	}

	// ================================================================== RESERVATION DETAIL
	routes.res = async function (name) {
		const r = await api(FO + "get_reservation", { name });
		const g = r.guest_info || {};
		const f = r.folio_info;
		const sup = S.boot.is_supervisor;
		const isIn = r.status === "Checked In",
			isRes = r.status === "Reserved";
		const acts = [];
		if (isRes) acts.push(`<button class="fo-btn fo-btn-ok" id="a-ci" ${r.arrival_date > S.boot.today ? "disabled title='Arrival date is in the future'" : ""}>Check in</button>`);
		if (isIn) acts.push(`<button class="fo-btn fo-btn-primary" id="a-co">Check out</button>`);
		if (isIn || isRes) acts.push(`<button class="fo-btn" id="a-dates">Dates / board</button>`);
		if (isIn && sup) acts.push(`<button class="fo-btn" id="a-move">Move room</button>`);
		if (isIn && S.boot.rfid_enabled) acts.push(`<button class="fo-btn" id="a-key">⌸ Key cards</button>`);
		if ((isIn || isRes) && sup) acts.push(`<button class="fo-btn fo-btn-danger" id="a-cancel">Cancel</button>`);
		acts.push(`<a class="fo-btn fo-btn-ghost" target="_blank" href="/app/hotel-reservation/${encodeURIComponent(r.name)}">Back office ↗</a>`);

		main.innerHTML = `
			<div class="toolbar"><a href="javascript:history.back()" class="muted">← Back</a></div>
			<div class="card"><div class="res-hero">
				<div class="res-room"><div><small>Room</small><b>${esc(r.room)}</b></div></div>
				<div><h2>${esc(g.full_name || r.guest)} ${badge(r.status)}</h2>
					<div class="meta"><span>${esc(r.name)}</span><span>${esc(r.room_type)}${r.board_type ? ` · <b>${esc(r.board_type)}</b>` : ""}</span>
					<span>${fdate(r.arrival_date)} → ${fdate(r.departure_date)} · ${r.nights} night${r.nights === 1 ? "" : "s"}</span>
					<span>${money(r.rate.final_rate)}/night${r.rate.discount_amount ? ` <span class="muted">(${money(r.rate.base_rate)} − ${money(r.rate.discount_amount)})</span>` : ""}</span></div></div>
				<div class="actions">${acts.join("")}</div>
			</div></div>
			<div class="grid g-side mt">
				<div id="folio-box"></div>
				<div class="grid" style="align-content:start">
					<div class="card"><div class="card-h"><h3>Guest</h3><div class="right"><a class="fo-btn fo-btn-sm" href="#/guest/${encodeURIComponent(r.guest)}">Profile</a></div></div>
						<div class="card-b"><dl class="kv">
							<dt>Name</dt><dd>${esc(g.full_name || r.guest)} ${g.guest_type && g.guest_type !== "Regular" ? badge(g.guest_type === "Blacklisted" ? "Cancelled" : "Reserved", g.guest_type) : ""}</dd>
							<dt>Phone</dt><dd>${esc(g.mobile_no || "—")}</dd><dt>Email</dt><dd>${esc(g.email_id || "—")}</dd>
							<dt>ID</dt><dd>${esc([g.identification_type, g.identification_no].filter(Boolean).join(" · ") || "—")}</dd>
							${r.is_company_guest ? `<dt>Billed to</dt><dd>${esc(r.company)}</dd>` : ""}
							${r.group_booking ? `<dt>Group</dt><dd>${esc(r.group_booking)}</dd>` : ""}
							<dt>Board</dt><dd>${esc(r.board_type || "—")}</dd>
							${r.rate_plan ? `<dt>Rate plan</dt><dd>${esc(r.rate_plan)}</dd>` : ""}
							${r.arriving_from ? `<dt>From</dt><dd>${esc(r.arriving_from)}</dd>` : ""}
						</dl></div></div>
					${S.boot.rfid_enabled ? `<div class="card"><div class="card-h"><h3>Key cards</h3></div><div class="card-b flush" id="kc-box"></div></div>` : ""}
				</div>
			</div>`;

		if (f) renderFolio($("#folio-box"), f, () => routes.res(name), r);
		else $("#folio-box").innerHTML = `<div class="card"><div class="empty">No folio linked</div></div>`;

		if ($("#kc-box"))
			$("#kc-box").innerHTML = table(
				[
					{ label: "Card", render: (c) => `<code>${esc(c.card_uid)}</code>` },
					{ label: "Room", key: "room" },
					{ label: "Status", render: (c) => badge(c.status) },
					{ label: "Valid until", render: (c) => `<span class="nowrap">${fdt(c.valid_to)}</span>` },
					{ label: "", cls: "right", render: (c) => (c.status === "Active" ? `<button class="fo-btn fo-btn-sm" data-lost="${esc(c.name)}">Lost</button>` : "") },
				],
				r.key_cards,
				{ empty: "No cards issued" }
			);
		$$("[data-lost]", main).forEach((b) => (b.onclick = async () => {
			const ok = await confirmBox("Report lost card", "Mark this card lost? You'll then issue a new key – the lock rejects the lost card once the new one is used.", "Mark lost", "fo-btn-danger");
			if (!ok) return;
			await api(KC + "report_lost", { key_card: b.dataset.lost, reason: "Reported lost at front desk" });
			await issueKeysModal(r, "new", "Replacement after lost card – re-issue ALL of the guest's keys.");
			routes.res(name);
		}));

		const reload = () => routes.res(name);
		const on = (id, fn) => $(id) && ($(id).onclick = fn);
		on("#a-ci", () => doCheckIn(name, reload));
		on("#a-co", () => doCheckOut(name, reload));
		on("#a-dates", () => changeDatesModal(r, reload));
		on("#a-move", () => moveRoomModal(r, reload));
		on("#a-key", () => keyMenu(r, reload));
		on("#a-cancel", async () => {
			const ok = await confirmBox("Cancel reservation", `Cancel <b>${esc(name)}</b>? This cannot be undone.`, "Cancel reservation", "fo-btn-danger");
			if (!ok) return;
			await api(HC.cancel, { name });
			toast("Reservation cancelled", "ok");
			reload();
		});
	};

	function changeDatesModal(r, after) {
		const fields = [];
		if (r.status === "Reserved") fields.push({ name: "arrival_date", label: "Arrival", type: "date", value: r.arrival_date, required: true });
		fields.push({ name: "departure_date", label: "Departure", type: "date", value: r.departure_date, required: true, hint: r.status === "Checked In" ? "Extend or shorten the stay. Key cards will need re-encoding." : "" });
		const boards = r.board_options || [];
		fields.push(
			boards.length
				? { name: "board_type", label: "Board (meal plan)", type: "select", full: true, value: r.board_type || "", options: [{ value: "", label: "Select board…" }].concat(boards.map((b) => ({ value: b.board_type, label: `${b.board_type} · ${money(b.rate)}/night` }))), hint: r.status === "Checked In" ? "A new board is charged from the next night audit." : "" }
				: { type: "html", full: true, html: `<div class="muted">Room type ${esc(r.room_type)} has no board rates – default rate applies.</div>` }
		);
		return formModal("Dates & board – " + r.name, fields, "Save", async (v) => {
			if (boards.length && !v.board_type) {
				toast("Select a board", "err");
				return false;
			}
			const out = await api(FO + "change_stay", { name: r.name, departure_date: v.departure_date, arrival_date: v.arrival_date, board_type: boards.length ? v.board_type : null });
			toast(`Stay updated · ${out.nights} nights`, "ok");
			if (v.departure_date !== r.departure_date && r.status === "Checked In" && S.boot.rfid_enabled && (r.key_cards || []).some((c) => c.status === "Active")) {
				const fresh = await api(FO + "get_reservation", { name: r.name });
				await issueKeysModal(fresh, "reencode", "Dates changed – place each of the guest's cards on the encoder to rewrite the expiry.");
			}
			after();
		});
	}

	async function moveRoomModal(r, after) {
		const rooms = await api(FO + "available_rooms", { arrival_date: S.boot.today, departure_date: r.departure_date, ignore_reservation: r.name });
		const opts = rooms.filter((x) => x.name !== r.room).map((x) => ({ value: x.name, label: `${x.name} · ${x.room_type}${x.status !== "Available" ? " (" + x.status + ")" : ""}` }));
		if (!opts.length) return toast("No rooms free until " + fdate(r.departure_date), "err");
		return formModal("Move room – " + r.name, [{ name: "new_room", label: "New room", type: "select", options: opts, full: true, hint: `Currently in ${esc(r.room)} (${esc(r.room_type)}). Old key cards are deactivated.` }], "Move guest", async (v) => {
			await api(HC.move, { reservation_name: r.name, new_room: v.new_room });
			toast(`Moved to room ${v.new_room}`, "ok");
			if (S.boot.rfid_enabled && S.boot.encoders.length) {
				const fresh = await api(FO + "get_reservation", { name: r.name });
				await issueKeysModal(fresh, "new", `Guest moved to ${v.new_room} – issue new keys, collect the old ones.`);
			}
			after();
		});
	}

	// ================================================================== FOLIO
	function renderFolio(box, f, reload, res) {
		const sup = S.boot.is_supervisor;
		const open = f.status === "Open";
		box.innerHTML = `<div class="card">
			<div class="card-h"><h3>Folio ${esc(f.name)}</h3> ${badge(f.status)}
				<div class="right">
					${open ? `<button class="fo-btn fo-btn-sm" id="f-charge">＋ Charge</button>` : ""}
					${["Open", "Closed"].includes(f.status) ? `<button class="fo-btn fo-btn-sm fo-btn-ok" id="f-pay">Take payment</button>` : ""}
					<button class="fo-btn fo-btn-sm" id="f-inv">Invoice</button>
					<a class="fo-btn fo-btn-sm" target="_blank" href="/printview?doctype=Guest%20Folio&name=${encodeURIComponent(f.name)}">Print</a>
				</div></div>
			<div class="card-b flush" style="max-height:440px;overflow:auto">${table(
				[
					{ label: "Date", render: (t) => `<span class="nowrap">${fdate(t.posting_date)}</span>` },
					{ label: "Description", render: (t) => `${esc(t.description || t.item)}${t.is_void ? ` <span class="muted">(void: ${esc(t.void_reason)})</span>` : ""}${t.bill_to && t.bill_to !== "Guest" ? ` <span class="badge b-reserved">${esc(t.bill_to)}</span>` : ""}` },
					{ label: "Qty", num: true, render: (t) => esc(t.qty || "") },
					{ label: "Amount", num: true, render: (t) => `<span style="${t.amount < 0 ? "color:var(--ok)" : ""}">${money(t.amount)}</span>` },
					{ label: "", cls: "right", render: (t) => (sup && !t.is_void && open ? `<button class="fo-btn fo-btn-sm fo-btn-ghost" data-void="${esc(t.name)}" title="Void">✕</button>` : "") },
				],
				f.transactions,
				{ empty: "No transactions yet", rowClass: (t) => (t.is_void ? "void" : "") }
			)}</div>
			<div class="totals">
				<div><div class="l">Charges</div><div class="v">${money(f.total_charges)}</div></div>
				<div><div class="l">Payments</div><div class="v">${money(f.total_payments)}</div></div>
				<div class="${f.outstanding_balance > 0 ? "due" : ""}"><div class="l">Balance due</div><div class="v">${money(Math.max(f.outstanding_balance || 0, 0))}</div></div>
				<div class="${f.excess_payment > 0 ? "credit" : ""}"><div class="l">Credit</div><div class="v">${money(f.excess_payment)}</div></div>
			</div>
			${(f.invoices || []).length ? `<div class="card-b" style="border-top:1px solid var(--line)"><span class="muted">Invoice:</span> ${f.invoices
				.map((i) => `<a href="#/invoice/${encodeURIComponent(i.name)}">${esc(i.name)}</a> ${badge(i.status === "Draft" ? "Provisional" : i.status, i.status)} ${money(i.grand_total)}${i.outstanding_amount > 0 && i.status !== "Draft" ? ` · <b style="color:var(--ooo)">${money(i.outstanding_amount)} due</b>` : ""}`)
				.join(" &nbsp; ")}</div>` : ""}
			</div>`;

		const on = (id, fn) => $(id, box) && ($(id, box).onclick = fn);
		on("#f-charge", () => chargeModal(f, reload));
		on("#f-pay", () => paymentModal(f, reload, res));
		on("#f-inv", async () => {
			let submit = 0;
			if (f.is_company_master && f.status !== "Closed") {
				const choice = await modal({
					title: "Invoice company",
					body: `<p style="margin:0">Bill <b>${esc(f.company)}</b> for this folio's charges. A draft can still change; submitting bills the company now (revenue recognised, payments reconcile against it).</p>`,
					buttons: [{ label: "Cancel", value: null }, { label: "Draft only", value: "draft" }, { label: "Submit to company", cls: "fo-btn-primary", value: "submit" }],
				});
				if (!choice) return;
				submit = choice === "submit" ? 1 : 0;
			} else {
				const ok = await confirmBox("Invoice", f.status === "Closed"
					? "Create and submit the invoice for this closed folio? Payments already made are reconciled against it."
					: "Create or refresh the draft invoice for this folio's charges? Payments are attached as advances. It is submitted automatically when the folio closes (check-out).", "Go");
				if (!ok) return;
			}
			const inv = await api(HC.invoice, { folio_name: f.name, submit });
			toast("Invoice created" + (inv && inv.name ? ": " + inv.name : typeof inv === "string" ? ": " + inv : ""), "ok");
			reload();
		});
		$$("[data-void]", box).forEach((b) => (b.onclick = () => {
			const reasons = S.boot.void_reasons.map((x) => ({ value: x.name, label: x.name + (x.description ? " – " + x.description : "") }));
			if (!reasons.length) return toast("Create an Allowance Reason Code in the back office first", "err");
			formModal("Void transaction", [{ name: "reason_code", label: "Reason", type: "select", options: reasons, full: true }], "Void", async (v) => {
				await api(HC.void, { folio_transaction_name: b.dataset.void, reason_code: v.reason_code });
				toast("Transaction voided", "ok");
				reload();
			});
		}));
	}

	function chargeModal(f, reload) {
		let picked = null;
		return formModal(
			"Post charge – " + f.name,
			[
				{ name: "item_q", label: "Item", placeholder: "Search items…", full: true, required: true },
				{ name: "description", label: "Description", full: true },
				{ name: "qty", label: "Qty", type: "number", value: 1, min: 0, step: "any" },
				{ name: "amount", label: "Amount (total)", type: "number", step: "0.01", required: true },
				{ name: "bill_to", label: "Bill to", type: "select", options: ["Guest", "Company", "Group"], value: "Guest" },
			],
			"Post charge",
			async (v) => {
				if (!picked) {
					toast("Pick an item from the list", "err");
					return false;
				}
				await api(FO + "post_charge", { folio: f.name, item: picked.item_code, amount: v.amount, qty: v.qty, description: v.description, bill_to: v.bill_to });
				toast("Charge posted", "ok");
				reload();
			},
			{
				onOpen: (root) => {
					const inp = $("[name=item_q]", root);
					typeahead(inp, async (q) => (await api(FO + "search_items", { txt: q }, { quiet: true })).map((i) => ({ ...i, label: i.item_name, sub: i.item_code + (i.standard_rate ? " · " + money(i.standard_rate) : "") })), (it) => {
						picked = it;
						inp.value = it.item_name;
						const d = $("[name=description]", root);
						if (!d.value) d.value = it.item_name;
						const a = $("[name=amount]", root);
						if (!a.value && it.standard_rate) a.value = it.standard_rate;
					});
				},
			}
		);
	}

	function paymentModal(f, reload, res) {
		const recs = S.boot.receptions;
		return formModal(
			"Take payment – " + f.name,
			[
				{ name: "amount", label: "Amount", type: "number", step: "0.01", value: f.outstanding_balance > 0 ? f.outstanding_balance : "", required: true },
				{ name: "mode_of_payment", label: "Mode of payment", type: "select", options: S.boot.modes_of_payment, value: S.boot.modes_of_payment.includes("Cash") ? "Cash" : S.boot.modes_of_payment[0], required: true },
				{ name: "hotel_reception", label: "Reception", type: "select", options: recs, value: (res && res.hotel_reception) || recs[0], required: true },
				{ name: "reference_no", label: "Reference (M-Pesa code, card slip…)" },
			],
			"Record payment",
			async (v) => {
				const pe = await api(FO + "take_payment", { folio: f.name, amount: v.amount, mode_of_payment: v.mode_of_payment, hotel_reception: v.hotel_reception, reference_no: v.reference_no });
				toast("Payment recorded · " + pe, "ok");
				reload();
			}
		);
	}

	routes.folios = async function () {
		let status = "Open",
			search = "";
		main.innerHTML = `${page("Folios", "Guest, company and group folios")}
			<div class="toolbar"><div class="chips" id="fs">${["Open", "Provisional", "Closed", ""].map((s) => `<button class="chip ${s === "Open" ? "on" : ""}" data-s="${s}">${s || "All"}</button>`).join("")}</div>
			<input class="inp" id="fq" placeholder="Search folio, room, guest, company…" style="min-width:260px"></div>
			<div class="card"><div class="card-b flush" id="fl"></div></div>`;
		const load = async () => {
			const rows = await api(FO + "list_folios", { status, search });
			$("#fl").innerHTML = table(
				[
					{ label: "Folio", render: (r) => `<b>${esc(r.name)}</b>${r.is_company_master ? ' <span class="badge b-reserved">Company master</span>' : ""}` },
					{ label: "Guest / Company", render: (r) => esc(r.company && r.is_company_master ? r.company : r.guest_name) },
					{ label: "Room", key: "room" },
					{ label: "Status", render: (r) => badge(r.status) },
					{ label: "Charges", num: true, render: (r) => money(r.total_charges) },
					{ label: "Paid", num: true, render: (r) => money(r.total_payments) },
					{ label: "Balance", num: true, render: (r) => (r.outstanding_balance > 0 ? `<b style="color:var(--ooo)">${money(r.outstanding_balance)}</b>` : money(r.outstanding_balance)) },
				],
				rows,
				{ click: true, empty: "No folios" }
			);
			bindRows($("#fl"), rows, (r) => (r.reservation && !r.is_company_master ? go("#/res/" + r.reservation) : go("#/folio/" + r.name)));
		};
		$$("#fs .chip").forEach((c) => (c.onclick = () => {
			$$("#fs .chip").forEach((x) => x.classList.remove("on"));
			c.classList.add("on");
			status = c.dataset.s;
			load();
		}));
		$("#fq").oninput = debounce((e) => ((search = e.target.value), load()), 300);
		await load();
	};
	routes.folio = async function (name) {
		const f = await api(FO + "get_folio", { name });
		main.innerHTML = `<div class="toolbar"><a href="javascript:history.back()" class="muted">← Back</a></div>${page("Folio " + f.name, esc(f.company || f.guest || ""))}<div id="fb"></div>`;
		renderFolio($("#fb"), f, () => routes.folio(name));
	};
	setActiveAlias("folio", "folios");

	// ================================================================== NEW BOOKING
	routes.new = async function (presetRoom) {
		const b = S.boot;
		let guest = null;
		const arr0 = S.date >= b.today ? S.date : b.today;
		main.innerHTML = `${page("New Booking", "Create a reservation – check in straight away for walk-ins")}
		<div class="grid g-side">
			<div class="card"><div class="card-b">
				<h3 style="margin:0 0 10px;font-size:14px">Guest</h3>
				<div class="field typeahead"><input class="inp" id="nb-gq" placeholder="Search existing guest by name, phone, ID…" autocomplete="off"></div>
				<div id="nb-gsel" class="mt muted">No guest selected – search above or fill in a new guest:</div>
				<div id="nb-new" class="mt">${fieldsHtml([
					{ name: "full_name", label: "Full name", required: true },
					{ name: "mobile_no", label: "Phone" },
					{ name: "email_id", label: "Email", type: "email" },
					{ name: "identification_type", label: "ID type", type: "select", options: ["", "National ID", "Passport", "Driver License"] },
					{ name: "identification_no", label: "ID number" },
				])}</div>
				<h3 style="margin:22px 0 10px;font-size:14px">Stay</h3>
				${fieldsHtml([
					{ name: "arrival_date", label: "Arrival", type: "date", value: arr0, required: true },
					{ name: "departure_date", label: "Departure", type: "date", value: addDays(arr0, 1), required: true },
					{ name: "room_type", label: "Room type", type: "select", options: [{ value: "", label: "Any type" }].concat(b.room_types.map((t) => ({ value: t.name, label: t.name }))) },
					{ name: "room", label: "Room", type: "select", options: [], required: true },
					{ name: "board_type", label: "Board (meal plan)", type: "select", options: [], hint: "Pick a room first – the price follows the board." },
					{ name: "rate_plan", label: "Rate plan", type: "select", options: [] },
					{ name: "hotel_reception", label: "Reception", type: "select", options: b.receptions },
					{ name: "discount_type", label: "Discount", type: "select", options: [{ value: "", label: "None" }, "Percentage", "Amount"] },
					{ name: "discount_value", label: "Discount value", type: "number", step: "0.01" },
					{ name: "is_company_guest", label: "Bill to a company", type: "check" },
					{ name: "company", label: "Company (Customer)", placeholder: "Search customer…" },
					{ name: "arriving_from", label: "Arriving from", full: true },
				])}
			</div></div>
			<div class="card" style="align-self:start;position:sticky;top:0"><div class="card-h"><h3>Summary</h3></div><div class="card-b" id="nb-sum"></div>
				<div class="fo-modal-f" style="border-radius:0 0 10px 10px">
					<button class="fo-btn" id="nb-save">Save reservation</button>
					<button class="fo-btn fo-btn-ok" id="nb-ci">Save &amp; check in</button>
				</div></div>
		</div>`;
		const F = (n) => $(`[name=${n}]`, main);
		const gq = $("#nb-gq");
		const pickGuest = (g) => {
			guest = g;
			gq.value = g.full_name;
			$("#nb-gsel").innerHTML = `Selected: <b>${esc(g.full_name)}</b> ${g.guest_type === "Blacklisted" ? badge("Cancelled", "Blacklisted") : ""} <a href="#" id="nb-clear">change</a>`;
			$("#nb-new").style.display = "none";
			$("#nb-clear").onclick = (e) => {
				e.preventDefault();
				guest = null;
				gq.value = "";
				$("#nb-gsel").textContent = "No guest selected – search above or fill in a new guest:";
				$("#nb-new").style.display = "";
			};
			summary();
		};
		typeahead(gq, async (q) => (await api(FO + "search_guests", { txt: q }, { quiet: true })).map((g) => ({ ...g, label: g.full_name, sub: [g.mobile_no, g.identification_no, g.guest_type !== "Regular" ? g.guest_type : ""].filter(Boolean).join(" · ") })), pickGuest);
		let company = null;
		typeahead(F("company"), async (q) => {
			const r = await api(CON + "search_customers", { txt: q }, { quiet: true });
			return (r || []).map((c) => ({ value: c.value, label: c.value, sub: c.description || "" }));
		}, (c) => {
			company = c.value;
			F("company").value = c.value;
			F("is_company_guest").checked = true;
		});

		const loadRooms = async () => {
			const a = F("arrival_date").value,
				d = F("departure_date").value;
			if (!a || !d || d <= a) {
				F("room").innerHTML = `<option value="">Pick valid dates</option>`;
				return summary();
			}
			const rooms = await api(FO + "available_rooms", { arrival_date: a, departure_date: d, room_type: F("room_type").value || null });
			const keep = F("room").value || presetRoom;
			F("room").innerHTML = `<option value="">${rooms.length ? "Select room (" + rooms.length + " free)" : "No rooms free"}</option>` + rooms.map((r) => `<option value="${esc(r.name)}" data-type="${esc(r.room_type)}" ${r.name === keep ? "selected" : ""}>${esc(r.name)} · ${esc(r.room_type)}${r.status === "Dirty" ? " (dirty)" : ""}</option>`).join("");
			presetRoom = null;
			loadPlans();
		};
		const loadPlans = () => {
			const opt = F("room").selectedOptions[0];
			const type = (opt && opt.dataset.type) || F("room_type").value;
			const plans = S.boot.rate_plans.filter((p) => !type || p.room_type === type);
			const cur = F("rate_plan").value;
			F("rate_plan").innerHTML = `<option value="">Standard rate</option>` + plans.map((p) => `<option value="${esc(p.name)}" ${p.name === cur ? "selected" : ""}>${esc(p.name)} · ${money(p.rate)}</option>`).join("");
			loadBoards(type);
			summary();
		};
		const loadBoards = async (type) => {
			const sel = F("board_type");
			const cur = sel.value;
			if (type) {
				sel.disabled = true;
				sel.innerHTML = `<option value="">Loading boards…</option>`;
			}
			const boards = type ? await fetchBoards(type) : [];
			sel.disabled = !type || !boards.length;
			sel.innerHTML = !type
				? `<option value="">Select a room first</option>`
				: !boards.length
				? `<option value="">No boards for ${esc(type)} – default rate</option>`
				: `<option value="">Select board…</option>` + boards.map((b) => `<option value="${esc(b.board_type)}" ${b.board_type === cur ? "selected" : ""}>${esc(b.board_type)} · ${money(b.rate)}/night</option>`).join("");
			// a board only makes sense with the room type it is priced for
			if (cur && !boards.some((b) => b.board_type === cur)) sel.value = "";
			sel.closest(".field").querySelector("label").textContent = "Board (meal plan)" + (boards.length ? " *" : "");
			summary();
		};
		const summary = debounce(async () => {
			const v = readForm(main);
			const opt = F("room").selectedOptions[0];
			const type = (opt && opt.dataset.type) || v.room_type;
			let q = { final_rate: 0, nights: 0, total: 0 };
			if (type && v.arrival_date && v.departure_date > v.arrival_date)
				q = await api(FO + "quote", { room_type: type, room: v.room || null, rate_plan: v.rate_plan || null, arrival_date: v.arrival_date, departure_date: v.departure_date, discount_type: v.discount_type || null, discount_value: v.discount_value || 0, board_type: v.board_type || null }, { quiet: true });
			const walkIn = v.arrival_date === S.boot.today;
			$("#nb-ci").style.display = walkIn ? "" : "none";
			$("#nb-sum").innerHTML = `<dl class="kv">
				<dt>Guest</dt><dd>${esc(guest ? guest.full_name : v.full_name || "—")}</dd>
				<dt>Room</dt><dd>${esc(v.room || "—")} <span class="muted">${esc(type || "")}</span></dd>
				<dt>Board</dt><dd>${esc(v.board_type || (type && boardsFor(type).length ? "— choose a board" : "Default rate"))}</dd>
				<dt>Dates</dt><dd>${fdate(v.arrival_date)} → ${fdate(v.departure_date)}</dd>
				<dt>Nights</dt><dd>${q.nights || 0}</dd>
				<dt>Rate</dt><dd>${money(q.final_rate)}${q.discount_amount ? ` <span class="muted">(−${money(q.discount_amount)})</span>` : ""}</dd>
				<dt>Total</dt><dd style="font-size:18px">${money(q.total)}</dd></dl>
				${walkIn ? "" : `<div class="alert alert-info mt">Arrival is not today, so check-in is available on the arrival date.</div>`}`;
		}, 250);
		["arrival_date", "departure_date", "room_type"].forEach((n) => (F(n).onchange = loadRooms));
		F("arrival_date").addEventListener("change", () => {
			if (F("departure_date").value <= F("arrival_date").value) F("departure_date").value = addDays(F("arrival_date").value, 1);
		});
		F("room").onchange = loadPlans;
		["rate_plan", "discount_type", "discount_value", "full_name"].forEach((n) => F(n).addEventListener("input", summary));
		F("rate_plan").onchange = summary;
		F("board_type").onchange = summary;

		const save = async (checkIn) => {
			const v = readForm(main);
			if (!guest && !v.full_name.trim()) return toast("Select or enter a guest", "err");
			if (!v.room) return toast("Select a room", "err");
			const roomType0 = (F("room").selectedOptions[0] || {}).dataset ? F("room").selectedOptions[0].dataset.type : v.room_type;
			if (boardsFor(roomType0).length && !v.board_type) return toast("Select a board (meal plan) – " + roomType0 + " is priced by board", "err");
			if (v.is_company_guest && !(company || v.company)) return toast("Pick the company to bill", "err");
			const opt = F("room").selectedOptions[0];
			const data = {
				guest: guest ? guest.name : null,
				new_guest: guest ? null : { full_name: v.full_name.trim(), mobile_no: v.mobile_no, email_id: v.email_id, identification_type: v.identification_type, identification_no: v.identification_no },
				room: v.room,
				room_type: (opt && opt.dataset.type) || v.room_type,
				arrival_date: v.arrival_date,
				departure_date: v.departure_date,
				rate_plan: v.rate_plan,
				board_type: v.board_type || null,
				hotel_reception: v.hotel_reception,
				discount_type: v.discount_type,
				discount_value: v.discount_value,
				is_company_guest: v.is_company_guest,
				company: v.is_company_guest ? company || v.company : null,
				arriving_from: v.arriving_from,
				check_in_now: checkIn ? 1 : 0,
			};
			$("#nb-save").disabled = $("#nb-ci").disabled = true;
			try {
				const out = await api(FO + "create_reservation", { data });
				toast(`Reservation ${out.name} created${out.checked_in ? " and checked in" : ""}`, "ok");
				refreshCounts();
				if (out.checked_in && S.boot.rfid_enabled && S.boot.encoders.length) {
					const res = await api(FO + "get_reservation", { name: out.name });
					await issueKeysModal(res, "new", "Walk-in checked in – issue key cards.");
				}
				go("#/res/" + out.name);
			} finally {
				if ($("#nb-save")) $("#nb-save").disabled = $("#nb-ci").disabled = false;
			}
		};
		if (S.prefillGuest) {
			pickGuest(S.prefillGuest);
			S.prefillGuest = null;
		}
		$("#nb-save").onclick = () => save(false);
		$("#nb-ci").onclick = () => save(true);
		if (presetRoom) {
			const t = (await api(FO + "room_rack", { date: S.date })).find((r) => r.name === presetRoom);
			if (t) F("room_type").value = t.room_type;
		}
		await loadRooms();
	};

	// ================================================================== TAPE CHART
	routes.tape = async function (startArg) {
		const days = 14;
		const start = startArg || addDays(S.date, -1);
		const end = addDays(start, days);
		const d = await api(HC.tape, { start_date: start, end_date: end });
		const dates = Array.from({ length: days }, (_, i) => addDays(start, i));
		const col = (s) => dates.indexOf(s);
		const roomIndex = {};
		d.rooms.forEach((r, i) => (roomIndex[r.name] = i));
		let html = `<div class="corner" style="grid-row:1;grid-column:1"></div>` + dates.map((x, ci) => {
			const dt = new Date(x + "T00:00:00");
			const wk = dt.getDay() === 0 || dt.getDay() === 6;
			return `<div class="hd ${x === S.boot.today ? "today" : ""} ${wk ? "wk" : ""}" style="grid-row:1;grid-column:${ci + 2}">${dt.toLocaleDateString(undefined, { weekday: "short" })}<br><b>${dt.getDate()}</b></div>`;
		}).join("");
		d.rooms.forEach((r, ri) => {
			html += `<div class="rm" style="grid-row:${ri + 2};grid-column:1">${esc(r.name)}<small>${esc(r.room_type)}</small></div>`;
			dates.forEach((x, ci) => (html += `<div class="cell" style="grid-row:${ri + 2};grid-column:${ci + 2}" data-room="${esc(r.name)}" data-date="${x}"></div>`));
		});
		d.bookings.forEach((b) => {
			const ri = roomIndex[b.room];
			if (ri == null) return;
			let s = col(String(b.arrival_date));
			let e = col(String(b.departure_date));
			if (s < 0) s = 0;
			if (e < 0) e = days;
			if (e <= s) return;
			html += `<div class="bk ${b.status === "Checked In" ? "in" : "rs"}" style="grid-row:${ri + 2};grid-column:${s + 2}/${e + 2}" data-res="${esc(b.name)}" title="${esc(b.guest)} · ${esc(b.name)}">${esc(b.guest)}</div>`;
		});
		main.innerHTML = `${page("Tape Chart", `${fdate(start)} – ${fdate(addDays(end, -1))}`, `
			<button class="fo-btn" data-shift="-7">‹ Week</button><button class="fo-btn" data-shift="0">Today</button><button class="fo-btn" data-shift="7">Week ›</button>`)}
			<div class="legend" style="margin-bottom:10px"><span style="--c:var(--occ)">Checked in</span><span style="--c:var(--res)">Reserved</span><span class="muted">Click an empty cell to book</span></div>
			<div class="card tape-wrap"><div class="tape" style="grid-template-columns:120px repeat(${days}, minmax(58px,1fr))">${html}</div></div>`;
		$$("[data-shift]", main).forEach((b) => (b.onclick = () => {
			const n = +b.dataset.shift;
			go("#/tape/" + (n === 0 ? addDays(S.boot.today, -1) : addDays(start, n)));
		}));
		$$(".bk", main).forEach((b) => (b.onclick = () => go("#/res/" + b.dataset.res)));
		$$(".cell", main).forEach((c) => (c.onclick = () => {
			if (c.dataset.date < S.boot.today) return;
			S.date = c.dataset.date;
			$("#fo-date").value = S.date;
			go("#/new/" + c.dataset.room);
		}));
	};

	// ================================================================== AVAILABILITY
	routes.availability = async function () {
		let a = S.date,
			d = addDays(S.date, 1);
		main.innerHTML = `${page("Availability", "Rooms free for a date range")}
			<div class="toolbar"><label class="muted">From <input type="date" class="inp" id="av-a" value="${a}"></label>
			<label class="muted">To <input type="date" class="inp" id="av-d" value="${d}"></label></div>
			<div id="av"></div>`;
		const load = async () => {
			a = $("#av-a").value;
			d = $("#av-d").value;
			if (!a || !d || d <= a) return ($("#av").innerHTML = `<div class="alert alert-warn">Departure must be after arrival</div>`);
			const r = await api(HC.avail, { start_date: a, end_date: d });
			$("#av").innerHTML = `<div class="stats">${r.summary.map((s) => `<div class="stat"><div class="l">${esc(s.room_type)}</div><div class="v" style="color:${s.available ? "var(--ok)" : "var(--ooo)"}">${s.available}<span class="muted" style="font-size:14px"> / ${s.total}</span></div></div>`).join("")}</div>
				<div class="card"><div class="card-b flush">${table(
					[
						{ label: "Room", render: (x) => `<b>${esc(x.room)}</b>` },
						{ label: "Type", key: "room_type" },
						{ label: "Status", render: (x) => badge(x.status) },
						{ label: "Details", key: "details" },
						{ label: "", cls: "right", render: (x) => (x.status === "Available" ? `<button class="fo-btn fo-btn-sm fo-btn-accent" data-book="${esc(x.room)}">Book</button>` : "") },
					],
					r.room_details
				)}</div></div>`;
			$$("[data-book]", main).forEach((b) => (b.onclick = () => {
				S.date = a;
				$("#fo-date").value = a;
				go("#/new/" + b.dataset.book);
			}));
		};
		$("#av-a").onchange = $("#av-d").onchange = load;
		await load();
	};

	// ================================================================== GUESTS
	routes.guests = async function () {
		main.innerHTML = `${page("Guests", "Guest profiles and stay history", `<button class="fo-btn fo-btn-accent" id="g-new">＋ New guest</button>`)}
			<div class="toolbar"><input class="inp" id="g-q" placeholder="Name, phone, email or ID…" style="min-width:300px"></div>
			<div class="card"><div class="card-b flush" id="g-l"></div></div>`;
		const load = async (q) => {
			const rows = await api(FO + "search_guests", { txt: q || "", limit: 100 });
			$("#g-l").innerHTML = table(
				[
					{ label: "Name", render: (g) => `<b>${esc(g.full_name)}</b>` },
					{ label: "Type", render: (g) => (g.guest_type === "Regular" ? `<span class="muted">Regular</span>` : badge(g.guest_type === "Blacklisted" ? "Cancelled" : "Reserved", g.guest_type)) },
					{ label: "Phone", key: "mobile_no" },
					{ label: "Email", key: "email_id" },
					{ label: "ID", key: "identification_no" },
				],
				rows,
				{ click: true, empty: "No guests found" }
			);
			bindRows($("#g-l"), rows, (g) => go("#/guest/" + encodeURIComponent(g.name)));
		};
		$("#g-q").oninput = debounce((e) => load(e.target.value), 300);
		$("#g-new").onclick = () => guestForm(null, (g) => go("#/guest/" + encodeURIComponent(g.name)));
		await load("");
	};

	function guestForm(g, after) {
		g = g || {};
		return formModal(
			g.name ? "Edit guest" : "New guest",
			[
				{ name: "full_name", label: "Full name", value: g.full_name, required: true, full: true },
				{ name: "guest_type", label: "Type", type: "select", options: ["Regular", "VIP", "Corporate", "Staff", "Blacklisted"], value: g.guest_type || "Regular" },
				{ name: "mobile_no", label: "Phone", value: g.mobile_no },
				{ name: "email_id", label: "Email", type: "email", value: g.email_id },
				{ name: "identification_type", label: "ID type", type: "select", options: ["", "National ID", "Passport", "Driver License"], value: g.identification_type },
				{ name: "identification_no", label: "ID number", value: g.identification_no },
				{ name: "address", label: "Address", type: "textarea", value: g.address, full: true },
			],
			"Save guest",
			async (v) => {
				if (g.name) v.name = g.name;
				const out = await api(FO + "save_guest", { data: v });
				toast("Guest saved", "ok");
				after && after(out);
			}
		);
	}

	routes.guest = async function (name) {
		const d = await api(FO + "get_guest", { name });
		const g = d.guest;
		main.innerHTML = `<div class="toolbar"><a href="javascript:history.back()" class="muted">← Back</a></div>
			${page(g.full_name, `${esc(g.guest_type)} · ${d.stays.length} stay(s) · lifetime charges ${money(d.total_spend)}`, `<button class="fo-btn" id="g-edit">Edit</button><button class="fo-btn fo-btn-accent" id="g-book">＋ Book for guest</button>`)}
			<div class="grid g-side">
				<div class="card"><div class="card-h"><h3>Stays</h3></div><div class="card-b flush" id="g-st"></div></div>
				<div class="card" style="align-self:start"><div class="card-h"><h3>Profile</h3></div><div class="card-b"><dl class="kv">
					<dt>Phone</dt><dd>${esc(g.mobile_no || "—")}</dd><dt>Email</dt><dd>${esc(g.email_id || "—")}</dd>
					<dt>ID</dt><dd>${esc([g.identification_type, g.identification_no].filter(Boolean).join(" · ") || "—")}</dd>
					<dt>Customer</dt><dd>${esc(g.customer || "—")}</dd><dt>Address</dt><dd>${esc(g.address || "—")}</dd></dl></div></div>
			</div>`;
		$("#g-st").innerHTML = table(
			[
				{ label: "Reservation", key: "name" },
				{ label: "Room", render: (s) => `${esc(s.room)} <span class="muted">${esc(s.room_type)}</span>` },
				{ label: "Stay", render: (s) => `${fdate(s.arrival_date)} → ${fdate(s.departure_date)}` },
				{ label: "Status", render: (s) => badge(s.status) },
			],
			d.stays,
			{ click: true, empty: "No stays yet" }
		);
		bindRows($("#g-st"), d.stays, (s) => go("#/res/" + s.name));
		$("#g-edit").onclick = () => guestForm(g, () => routes.guest(name));
		$("#g-book").onclick = () => {
			S.prefillGuest = { name: g.name, full_name: g.full_name, guest_type: g.guest_type };
			go("#/new");
		};
	};
	setActiveAlias("guest", "guests");
	setActiveAlias("res", "reservations");

	// ================================================================== HOUSEKEEPING
	routes.housekeeping = async function () {
		const rooms = await api(HC.hk_list);
		let filter = "Dirty";
		const render = () => {
			const list = rooms.filter((r) => filter === "all" || r.status === filter);
			$("#hk").innerHTML = list.length
				? `<div class="rooms">${list
						.map(
							(r) => `<div class="room st-${slug(r.status)}" style="cursor:default">
						<div class="no">${esc(r.name)}<small>${esc(r.status)}</small></div><div class="ty">${esc(r.room_type)}</div>
						<div class="chips" style="margin-top:auto">${r.status !== "Available" && r.status !== "Occupied" ? `<button class="chip" data-r="${esc(r.name)}" data-s="Available">Clean</button>` : ""}
						${r.status !== "Dirty" ? `<button class="chip" data-r="${esc(r.name)}" data-s="Dirty">Dirty</button>` : ""}
						${r.status !== "Out of Order" ? `<button class="chip" data-r="${esc(r.name)}" data-s="Out of Order">OOO</button>` : ""}</div></div>`
						)
						.join("")}</div>`
				: `<div class="empty">No rooms with status “${esc(filter)}”</div>`;
			$$("[data-r]", main).forEach((b) => (b.onclick = async () => {
				await api(HC.hk_set, { room: b.dataset.r, status: b.dataset.s });
				const r = rooms.find((x) => x.name === b.dataset.r);
				r.status = b.dataset.s === "Available" && r.status === "Occupied" ? "Occupied" : b.dataset.s;
				const fresh = await api(HC.hk_list, {}, { quiet: true });
				rooms.splice(0, rooms.length, ...fresh);
				toast(`Room ${b.dataset.r} → ${b.dataset.s === "Available" ? "Clean" : b.dataset.s}`, "ok");
				render();
				counts();
			}));
		};
		const counts = () =>
			$$("#hk-f .chip").forEach((c) => {
				const s = c.dataset.f;
				const n = s === "all" ? rooms.length : rooms.filter((r) => r.status === s).length;
				c.textContent = (s === "all" ? "All" : s) + " (" + n + ")";
			});
		main.innerHTML = `${page("Housekeeping", "Room cleaning status")}
			<div class="toolbar"><div class="chips" id="hk-f">${["Dirty", "Available", "Occupied", "Out of Order", "all"].map((s) => `<button class="chip ${s === filter ? "on" : ""}" data-f="${s}"></button>`).join("")}</div></div>
			<div id="hk"></div>`;
		counts();
		$$("#hk-f .chip").forEach((c) => (c.onclick = () => {
			$$("#hk-f .chip").forEach((x) => x.classList.remove("on"));
			c.classList.add("on");
			filter = c.dataset.f;
			render();
		}));
		render();
	};

	// ================================================================== MAINTENANCE
	routes.maintenance = async function () {
		let status = "";
		main.innerHTML = `${page("Maintenance", "Room issues and repairs", `<button class="fo-btn fo-btn-accent" id="m-new">＋ Report issue</button>`)}
			<div class="toolbar"><div class="chips" id="m-f">${[["", "Open"], ["Completed", "Completed"]].map(([k, l]) => `<button class="chip ${k === "" ? "on" : ""}" data-s="${k}">${l}</button>`).join("")}</div></div>
			<div class="card"><div class="card-b flush" id="m-l"></div></div>`;
		const statuses = ["Reported", "In Progress", "Completed", "Cancelled"];
		const load = async () => {
			const rows = await api(FO + "maintenance_list", { status: status || null });
			$("#m-l").innerHTML = table(
				[
					{ label: "Room", render: (r) => `<b>${esc(r.room)}</b>` },
					{ label: "Issue", render: (r) => `${esc(r.issue_type)}<div class="muted">${esc((r.description || "").slice(0, 90))}</div>` },
					{ label: "Reported", render: (r) => `${fdt(r.creation)}<div class="muted">${esc(r.reported_by || "")}</div>` },
					{ label: "Status", render: (r) => badge(r.status) },
					{ label: "", cls: "right", render: (r) => `<select class="inp" style="width:auto;height:30px" data-m="${esc(r.name)}">${statuses.map((s) => `<option ${s === r.status ? "selected" : ""}>${s}</option>`).join("")}</select>` },
				],
				rows,
				{ empty: "No open maintenance requests" }
			);
			$$("[data-m]", main).forEach((s) => (s.onchange = async () => {
				let notes = null;
				if (s.value === "Completed") {
					const r = await formModal("Resolution", [{ name: "notes", label: "Resolution notes", type: "textarea", full: true }], "Complete", async (v) => v.notes || " ");
					if (!r) return load();
					notes = r;
				}
				await api(FO + "maintenance_save", { name: s.dataset.m, status: s.value, resolution_notes: notes, room: null, issue_type: null });
				toast("Updated", "ok");
				if (s.value === "Completed") toast("Remember to mark the room Clean/Available in Housekeeping if it was out of order.");
				load();
			}));
		};
		$$("#m-f .chip").forEach((c) => (c.onclick = () => {
			$$("#m-f .chip").forEach((x) => x.classList.remove("on"));
			c.classList.add("on");
			status = c.dataset.s;
			load();
		}));
		$("#m-new").onclick = async () => {
			const rooms = (await api(HC.hk_list)).map((r) => r.name);
			formModal(
				"Report maintenance issue",
				[
					{ name: "room", label: "Room", type: "select", options: rooms, required: true },
					{ name: "issue_type", label: "Issue type", type: "select", options: S.boot.issue_types.filter(Boolean), required: true },
					{ name: "description", label: "Description", type: "textarea", full: true },
					{ name: "set_out_of_order", label: "Take room out of order (only if vacant)", type: "check", full: true },
				],
				"Report",
				async (v) => {
					await api(FO + "maintenance_save", v);
					toast("Issue reported", "ok");
					load();
				}
			);
		};
		await load();
	};

	// ================================================================== LOST & FOUND
	routes.lostfound = async function () {
		let status = "Found";
		main.innerHTML = `${page("Lost & Found", "Items found on property", `<button class="fo-btn fo-btn-accent" id="lf-new">＋ Log item</button>`)}
			<div class="toolbar"><div class="chips" id="lf-f">${["Found", "Claimed", "Disposed", ""].map((s) => `<button class="chip ${s === "Found" ? "on" : ""}" data-s="${s}">${s || "All"}</button>`).join("")}</div></div>
			<div class="card"><div class="card-b flush" id="lf-l"></div></div>`;
		const load = async () => {
			const rows = await api(FO + "lost_found_list", { status: status || null });
			$("#lf-l").innerHTML = table(
				[
					{ label: "Item", render: (r) => `<b>${esc(r.item_name)}</b><div class="muted">${esc(r.name)}</div>` },
					{ label: "Found in", render: (r) => esc(r.found_location || "—") },
					{ label: "Date", render: (r) => fdate(r.found_date) },
					{ label: "Finder", key: "finder" },
					{ label: "Status", render: (r) => badge(r.status) + (r.claimant_info ? `<div class="muted">${esc(r.claimant_info)}</div>` : "") },
					{ label: "", cls: "right nowrap", render: (r) => (r.status === "Found" ? `<button class="fo-btn fo-btn-sm" data-claim="${esc(r.name)}">Claimed</button> <button class="fo-btn fo-btn-sm fo-btn-ghost" data-disp="${esc(r.name)}">Dispose</button>` : "") },
				],
				rows,
				{ empty: "No items" }
			);
			$$("[data-claim]", main).forEach((b) => (b.onclick = () =>
				formModal("Item claimed", [{ name: "claimant_info", label: "Claimed by (name, phone, ID)", type: "textarea", full: true, required: true }], "Mark claimed", async (v) => {
					await api(FO + "lost_found_save", { name: b.dataset.claim, status: "Claimed", claimant_info: v.claimant_info });
					toast("Marked claimed", "ok");
					load();
				})));
			$$("[data-disp]", main).forEach((b) => (b.onclick = async () => {
				if (!(await confirmBox("Dispose item", "Mark this item as disposed?", "Dispose", "fo-btn-danger"))) return;
				await api(FO + "lost_found_save", { name: b.dataset.disp, status: "Disposed" });
				load();
			}));
		};
		$$("#lf-f .chip").forEach((c) => (c.onclick = () => {
			$$("#lf-f .chip").forEach((x) => x.classList.remove("on"));
			c.classList.add("on");
			status = c.dataset.s;
			load();
		}));
		$("#lf-new").onclick = async () => {
			const rooms = (await api(HC.hk_list)).map((r) => r.name);
			formModal(
				"Log found item",
				[
					{ name: "item_name", label: "Item", required: true, full: true },
					{ name: "found_location", label: "Found in room", type: "select", options: [""].concat(rooms) },
					{ name: "finder", label: "Found by" },
				],
				"Save",
				async (v) => {
					await api(FO + "lost_found_save", v);
					toast("Item logged", "ok");
					load();
				}
			);
		};
		await load();
	};

	// ================================================================== INVOICES
	routes.invoices = async function () {
		const q = { status: "", search: "", from_date: "", to_date: "" };
		main.innerHTML = `${page("Invoices", "Folio invoices – drafts are submitted when the folio closes")}
			<div class="toolbar"><div class="chips" id="iv-s">${["", "Draft", "Unpaid", "Paid"].map((s) => `<button class="chip ${s === "" ? "on" : ""}" data-s="${s}">${s || "All"}</button>`).join("")}</div>
			<input class="inp" id="iv-q" placeholder="Invoice, customer, folio…" style="min-width:240px">
			<label class="muted">From <input class="inp" type="date" id="iv-f"></label><label class="muted">To <input class="inp" type="date" id="iv-t"></label></div>
			<div class="card"><div class="card-b flush" id="iv-l"></div></div>`;
		const load = async () => {
			const rows = await api(CON + "invoices", q);
			const due = rows.filter((r) => r.docstatus === 1).reduce((a, r) => a + (r.outstanding_amount || 0), 0);
			$("#iv-l").innerHTML = table(
				[
					{ label: "Invoice", render: (r) => `<b>${esc(r.name)}</b><div class="muted">${esc(r.guest_folio)}</div>` },
					{ label: "Customer", render: (r) => esc(r.customer_name || r.customer) },
					{ label: "Date", render: (r) => fdate(r.posting_date) },
					{ label: "Status", render: (r) => badge(r.status === "Draft" ? "Provisional" : r.status, r.status) },
					{ label: "Total", num: true, render: (r) => money(r.grand_total) },
					{ label: "Outstanding", num: true, render: (r) => (r.outstanding_amount > 0 && r.docstatus === 1 ? `<b style="color:var(--ooo)">${money(r.outstanding_amount)}</b>` : money(r.outstanding_amount)) },
				],
				rows,
				{ click: true, empty: "No invoices" }
			) + (rows.length ? `<div class="card-b muted" style="border-top:1px solid var(--line)">${rows.length} invoice(s) · outstanding on submitted: <b>${money(due)}</b></div>` : "");
			bindRows($("#iv-l"), rows, (r) => go("#/invoice/" + encodeURIComponent(r.name)));
		};
		$$("#iv-s .chip").forEach((c) => (c.onclick = () => { $$("#iv-s .chip").forEach((x) => x.classList.remove("on")); c.classList.add("on"); q.status = c.dataset.s; load(); }));
		$("#iv-q").oninput = debounce((e) => ((q.search = e.target.value), load()), 300);
		$("#iv-f").onchange = (e) => ((q.from_date = e.target.value), load());
		$("#iv-t").onchange = (e) => ((q.to_date = e.target.value), load());
		await load();
	};

	routes.invoice = async function (name) {
		const v = await api(CON + "get_invoice", { name });
		const draft = v.docstatus === 0;
		main.innerHTML = `<div class="toolbar"><a href="javascript:history.back()" class="muted">← Back</a></div>
			${page("Invoice " + v.name, `${esc(v.customer_name || v.customer)} · ${fdate(v.posting_date)} · ${badge(draft ? "Provisional" : v.status, v.status)}`, `
				${draft && S.boot.is_supervisor ? `<button class="fo-btn fo-btn-primary" id="iv-submit">Submit invoice</button>` : ""}
				${!draft && v.outstanding_amount > 0 ? `<button class="fo-btn fo-btn-ok" id="iv-pay">Take payment</button>` : ""}
				<a class="fo-btn" target="_blank" href="/printview?doctype=Sales%20Invoice&name=${encodeURIComponent(v.name)}">Print</a>
				${v.reservation ? `<a class="fo-btn" href="#/res/${encodeURIComponent(v.reservation)}">Reservation</a>` : `<a class="fo-btn" href="#/folio/${encodeURIComponent(v.guest_folio)}">Folio</a>`}`)}
			${draft ? `<div class="alert alert-info">Draft: it refreshes whenever the folio changes and is submitted automatically when the folio closes.</div>` : ""}
			<div class="grid g-side">
				<div class="card"><div class="card-h"><h3>Lines</h3></div><div class="card-b flush">${table(
					[{ label: "Item", render: (i) => `${esc(i.description || i.item_code)}<div class="muted">${esc(i.item_code)}</div>` },
					 { label: "Qty", num: true, key: "qty" }, { label: "Rate", num: true, render: (i) => money(i.rate) }, { label: "Amount", num: true, render: (i) => money(i.amount) }], v.items)}
					<div class="totals">
						<div><div class="l">Net</div><div class="v">${money(v.net_total)}</div></div>
						<div><div class="l">Discount</div><div class="v">${money(v.discount_amount)}</div></div>
						<div><div class="l">Grand total</div><div class="v">${money(v.grand_total)}</div></div>
						<div class="${v.outstanding_amount > 0 ? "due" : "credit"}"><div class="l">Outstanding</div><div class="v">${money(v.outstanding_amount)}</div></div>
					</div></div>
				<div class="grid" style="align-content:start">
					<div class="card"><div class="card-h"><h3>Payments</h3></div><div class="card-b">
						${v.advances.length || v.payments.length ? `<dl class="kv">${v.advances.map((a) => `<dt>Advance</dt><dd>${esc(a.reference)} · ${money(a.allocated)}</dd>`).join("")}
						${v.payments.map((p) => `<dt>${fdate(p.posting_date)}</dt><dd>${esc(p.payment_entry)} · ${esc(p.mode_of_payment || "")} · ${money(p.allocated_amount)}</dd>`).join("")}</dl>` : `<div class="muted">No payments allocated yet</div>`}
					</div></div>
					${v.taxes.length ? `<div class="card"><div class="card-h"><h3>Taxes</h3></div><div class="card-b"><dl class="kv">${v.taxes.map((t) => `<dt>${esc(t.description)}</dt><dd>${money(t.amount)}</dd>`).join("")}</dl></div></div>` : ""}
					${v.etims.sent ? `<div class="card"><div class="card-b">${badge("Completed", "Sent to eTIMS")}</div></div>` : ""}
				</div></div>`;
		const on = (id, fn) => $(id) && ($(id).onclick = fn);
		on("#iv-submit", async () => {
			if (!(await confirmBox("Submit invoice", "Submit now? Revenue is recognised and the invoice can no longer change (cancel & amend in the back office if needed).", "Submit"))) return;
			await api(CON + "submit_invoice", { name: v.name });
			toast("Invoice submitted", "ok");
			routes.invoice(name);
		});
		on("#iv-pay", async () => {
			const f = await api(FO + "get_folio", { name: v.guest_folio });
			f.outstanding_balance = Math.max(f.outstanding_balance, v.outstanding_amount);
			await paymentModal(f, () => routes.invoice(name));
		});
	};
	setActiveAlias("invoice", "invoices");

	// ================================================================== GROUPS
	routes.groups = async function () {
		const rows = await api(FO + "group_list");
		main.innerHTML = `${page("Group Bookings", "Tour groups, conferences and corporate blocks", `<a class="fo-btn fo-btn-accent" href="#/group/new">＋ New group</a>`)}
			<div class="card"><div class="card-b flush" id="gl"></div></div>`;
		$("#gl").innerHTML = table(
			[
				{ label: "Group", render: (r) => `<b>${esc(r.group_name)}</b><div class="muted">${esc(r.master_payer || "")}</div>` },
				{ label: "Dates", render: (r) => `${fdate(r.arrival_date)} → ${fdate(r.departure_date)}` },
				{ label: "Rooms", num: true, render: (r) => `${r.reservations} / ${r.rooms}` },
				{ label: "Status", render: (r) => badge(r.status) },
			],
			rows,
			{ click: true, empty: "No group bookings" }
		);
		bindRows($("#gl"), rows, (r) => go("#/group/" + encodeURIComponent(r.name)));
	};

	routes.group = async function (name) {
		const isNew = !name || name === "new";
		const d = isNew ? { group: { status: "Tentative", rooms: [] }, reservations: [] } : await api(CON + "get_group", { name });
		const g = d.group;
		const locked = !!g.master_folio;
		const boards = [...new Set(Object.values(S.boot.board_rates || {}).flat().map((b) => b.board_type))];
		let rooms = (g.rooms || []).map((r) => ({ room: r.room, board_type: r.board_type || "", rate_plan: r.rate_plan || "" }));
		const isIn = g.status === "In House";
		main.innerHTML = `<div class="toolbar"><a href="#/groups" class="muted">← Groups</a></div>
			${page(isNew ? "New group booking" : g.group_name, isNew ? "Rooms are reserved when the group is confirmed" : `${badge(g.status)} ${g.master_folio ? "· master folio " + esc(g.master_folio) : ""}`,
				!isNew ? `${g.status === "Confirmed" ? `<button class="fo-btn fo-btn-ok" id="g-in">Check in all</button>` : ""}
				${isIn ? `<button class="fo-btn" id="g-out">Check out all</button>` : ""}
				${g.master_folio ? `<a class="fo-btn" href="#/folio/${encodeURIComponent(g.master_folio)}">Master folio</a>` : ""}` : "")}
			<div class="grid g-side">
				<div class="card"><div class="card-b">
					${fieldsHtml([
						{ name: "group_name", label: "Group name", value: g.group_name, required: true },
						{ name: "master_payer", label: "Master payer (customer)", value: g.master_payer, placeholder: "Search customer…", hint: "Required to confirm" },
						{ name: "arrival_date", label: "Arrival", type: "date", value: g.arrival_date || S.date, required: true },
						{ name: "departure_date", label: "Departure", type: "date", value: g.departure_date || addDays(S.date, 1), required: true },
						{ name: "board_type", label: "Board for all rooms", type: "select", value: g.board_type || "", options: [{ value: "", label: "None / per room" }].concat(boards) },
						{ name: "status", label: "Status", type: "select", value: g.status, options: ["Tentative", "Confirmed", "In House", "Checked Out", "Cancelled"], hint: "Confirmed creates the master folio and a reservation per room" },
						{ name: "discount_type", label: "Group discount", type: "select", value: g.discount_type || "", options: [{ value: "", label: "None" }, "Percentage", "Amount"] },
						{ name: "discount_value", label: "Discount value", type: "number", step: "0.01", value: g.discount_value || "" },
					])}
					<h3 style="margin:20px 0 8px;font-size:14px">Rooms ${locked ? '<span class="muted" style="font-weight:400">(locked – group confirmed)</span>' : ""}</h3>
					<div id="g-rooms"></div>
					${locked ? "" : `<div class="toolbar mt"><button class="fo-btn fo-btn-sm" id="g-add">＋ Add rooms</button></div>`}
					<div class="fo-modal-f" style="margin:16px -16px -14px;border-radius:0 0 10px 10px"><button class="fo-btn fo-btn-primary" id="g-save">${isNew ? "Create group" : "Save"}</button></div>
				</div></div>
				<div class="card" style="align-self:start"><div class="card-h"><h3>Reservations</h3></div><div class="card-b flush" id="g-res"></div></div>
			</div>`;
		const F = (n) => $(`[name=${n}]`, main);
		let payer = g.master_payer || null;
		typeahead(F("master_payer"), async (t) => ((await api(CON + "search_customers", { txt: t }, { quiet: true })) || []).map((c) => ({ value: c.value, label: c.value, sub: c.description || "" })), (c) => { payer = c.value; F("master_payer").value = c.value; });
		const drawRooms = () => {
			$("#g-rooms").innerHTML = rooms.length ? `<table class="t"><thead><tr><th>Room</th><th>Board</th><th></th></tr></thead><tbody>${rooms.map((r, i) => `<tr><td><b>${esc(r.room)}</b>${i === 0 ? ' <span class="muted">(master payer room)</span>' : ""}</td>
				<td>${locked ? esc(r.board_type || "—") : `<select class="inp" data-rb="${i}" style="height:30px"><option value="">Group board</option>${boards.map((b) => `<option ${b === r.board_type ? "selected" : ""}>${esc(b)}</option>`).join("")}</select>`}</td>
				<td class="right">${locked ? "" : `<button class="fo-btn fo-btn-sm fo-btn-ghost" data-rm="${i}">✕</button>`}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No rooms yet</div>`;
			$$("[data-rb]", main).forEach((s) => (s.onchange = () => (rooms[+s.dataset.rb].board_type = s.value)));
			$$("[data-rm]", main).forEach((b) => (b.onclick = () => { rooms.splice(+b.dataset.rm, 1); drawRooms(); }));
		};
		drawRooms();
		$("#g-res").innerHTML = table(
			[{ label: "Room", render: (r) => `<b>${esc(r.room)}</b>${r.board_type ? `<div class="muted">${esc(r.board_type)}</div>` : ""}` }, { label: "Guest", key: "guest" }, { label: "Status", render: (r) => badge(r.status) }],
			d.reservations, { click: true, empty: "Created when the group is confirmed" });
		bindRows($("#g-res"), d.reservations, (r) => go("#/res/" + r.name));
		$("#g-add") && ($("#g-add").onclick = async () => {
			const a = F("arrival_date").value, dd = F("departure_date").value;
			const free = (await api(FO + "available_rooms", { arrival_date: a, departure_date: dd })).filter((r) => !rooms.some((x) => x.room === r.name));
			if (!free.length) return toast("No free rooms for these dates", "err");
			modal({
				title: "Add rooms", wide: true,
				body: `<div class="muted" style="margin-bottom:8px">Free ${fdate(a)} → ${fdate(dd)}</div><div class="chips">${free.map((r) => `<label class="chip"><input type="checkbox" value="${esc(r.name)}" style="margin-right:6px">${esc(r.name)} · ${esc(r.room_type)}</label>`).join("")}</div>`,
				buttons: [{ label: "Cancel", value: null }, { label: "Add selected", cls: "fo-btn-primary", action: (c, root) => { $$("input:checked", root).forEach((i) => rooms.push({ room: i.value, board_type: "" })); drawRooms(); } }],
			});
		});
		$("#g-save").onclick = async () => {
			const v = readForm(main);
			if (!v.group_name) return toast("Group name is required", "err");
			const data = Object.assign({}, v, { master_payer: payer || v.master_payer || null, name: isNew ? null : g.name });
			if (!locked) data.rooms = rooms;
			delete data.undefined;
			const out = await api(CON + "save_group", { data });
			toast("Group saved", "ok");
			isNew ? go("#/group/" + encodeURIComponent(out)) : routes.group(out);
		};
		$("#g-in") && ($("#g-in").onclick = async () => {
			if (!(await confirmBox("Mass check-in", `Check in all Reserved rooms of <b>${esc(g.group_name)}</b>?`, "Check in all", "fo-btn-ok"))) return;
			await api(HC.grp_in, { group_booking: g.name });
			toast("Group checked in – issue key cards from each reservation", "ok");
			routes.group(g.name);
		});
		$("#g-out") && ($("#g-out").onclick = async () => {
			if (!(await confirmBox("Mass check-out", `Check out all rooms of <b>${esc(g.group_name)}</b>?`, "Check out all"))) return;
			await api(HC.grp_out, { group_booking: g.name });
			toast("Group checked out", "ok");
			routes.group(g.name);
		});
	};
	setActiveAlias("group", "groups");

	// ================================================================== COMPANY ACCOUNTS
	routes.companies = async function () {
		const rows = await api(CON + "company_accounts");
		main.innerHTML = `${page("Company Accounts", "City ledger – companies billed for their guests", S.boot.is_supervisor ? `<button class="fo-btn fo-btn-accent" id="c-new">＋ Open account</button>` : "")}
			<div class="card"><div class="card-b flush" id="c-l"></div></div>`;
		$("#c-l").innerHTML = table(
			[
				{ label: "Company", render: (r) => `<b>${esc(r.company)}</b><div class="muted">${esc(r.name)} · ${badge(r.status)}</div>` },
				{ label: "In-house", num: true, key: "in_house" },
				{ label: "Unbilled on folio", num: true, render: (r) => money(r.outstanding_balance) },
				{ label: "Unpaid invoices", num: true, render: (r) => (r.unpaid_invoices > 0 ? `<b style="color:var(--ooo)">${money(r.unpaid_invoices)}</b>` : money(0)) },
				{ label: "", cls: "right nowrap", render: (r) => `<a class="fo-btn fo-btn-sm" href="#/folio/${encodeURIComponent(r.name)}">Folio</a> <a class="fo-btn fo-btn-sm" href="#/company/${encodeURIComponent(r.company)}">Statement</a>` },
			],
			rows,
			{ empty: "No company accounts yet – they open automatically when a company guest checks in" }
		);
		$("#c-new") && ($("#c-new").onclick = () => {
			let cust = null;
			formModal("Open company account", [{ name: "customer", label: "Company (Customer)", placeholder: "Search customer…", full: true, required: true }], "Open account", async (v) => {
				const f = await api(CON + "create_company_account", { customer: cust || v.customer });
				toast("Account " + f + " opened", "ok");
				routes.companies();
			}, { onOpen: (root) => typeahead($("[name=customer]", root), async (t) => ((await api(CON + "search_customers", { txt: t }, { quiet: true })) || []).map((c) => ({ value: c.value, label: c.value })), (c) => { cust = c.value; $("[name=customer]", root).value = c.value; }) });
		});
	};
	routes.company = async function (customer) {
		const s = await api(CON + "company_statement", { customer });
		main.innerHTML = `<div class="toolbar"><a href="#/companies" class="muted">← Company accounts</a></div>
			${page(customer, "Statement of account", `<button class="fo-btn" onclick="window.print()">Print</button>`)}
			<div class="stats"><div class="stat"><div class="l">Invoiced</div><div class="v">${money(s.billed)}</div></div>
			<div class="stat"><div class="l">Received</div><div class="v">${money(s.received)}</div></div>
			<div class="stat accent"><div class="l">Balance</div><div class="v">${money(s.balance)}</div></div></div>
			<div class="grid g2"><div class="card"><div class="card-h"><h3>Invoices</h3></div><div class="card-b flush" id="cs-i"></div></div>
			<div class="card"><div class="card-h"><h3>Payments</h3></div><div class="card-b flush" id="cs-p"></div></div></div>`;
		$("#cs-i").innerHTML = table([{ label: "Invoice", key: "name" }, { label: "Date", render: (r) => fdate(r.posting_date) }, { label: "Total", num: true, render: (r) => money(r.grand_total) }, { label: "Due", num: true, render: (r) => money(r.outstanding_amount) }], s.invoices, { click: true, empty: "No invoices" });
		bindRows($("#cs-i"), s.invoices, (r) => go("#/invoice/" + encodeURIComponent(r.name)));
		$("#cs-p").innerHTML = table([{ label: "Payment", render: (r) => `${esc(r.name)}${r.payment_type === "Pay" ? ' <span class="badge b-cancelled">refund</span>' : ""}` }, { label: "Date", render: (r) => fdate(r.posting_date) }, { label: "Mode", key: "mode_of_payment" }, { label: "Amount", num: true, render: (r) => money(r.paid_amount) }], s.payments, { empty: "No payments" });
	};
	setActiveAlias("company", "companies");

	// ================================================================== PAYMENTS & REFUNDS
	routes.payments = async function () {
		const q = { from_date: S.date, to_date: S.date, mode_of_payment: "" };
		main.innerHTML = `${page("Payments & Refunds", "Folio receipts and refunds", `<button class="fo-btn" onclick="window.print()">Print</button>${S.boot.is_supervisor ? `<button class="fo-btn fo-btn-danger" id="p-ref">Refund guest credit</button>` : ""}`)}
			<div class="toolbar"><label class="muted">From <input class="inp" type="date" id="p-f" value="${q.from_date}"></label>
			<label class="muted">To <input class="inp" type="date" id="p-t" value="${q.to_date}"></label>
			<select class="inp" id="p-m"><option value="">All modes</option>${S.boot.modes_of_payment.map((m) => `<option>${esc(m)}</option>`).join("")}</select></div>
			<div id="p-sum"></div><div class="card"><div class="card-b flush" id="p-l"></div></div>`;
		const load = async () => {
			const d = await api(CON + "payments", q);
			$("#p-sum").innerHTML = `<div class="stats">${Object.entries(d.by_mode).map(([m, v]) => `<div class="stat"><div class="l">${esc(m)}</div><div class="v" style="font-size:19px">${money(v)}</div></div>`).join("")}
				<div class="stat accent"><div class="l">Net received</div><div class="v" style="font-size:19px">${money(d.net)}</div></div></div>`;
			$("#p-l").innerHTML = table(
				[
					{ label: "Entry", render: (r) => `<b>${esc(r.name)}</b>${r.payment_type === "Pay" ? ' <span class="badge b-cancelled">refund</span>' : ""}<div class="muted">${fdate(r.posting_date)}</div>` },
					{ label: "Payer", render: (r) => `${esc(r.party_name || r.party)}${r.room_number ? `<div class="muted">Room ${esc(r.room_number)}</div>` : ""}` },
					{ label: "Folio", render: (r) => `<a href="#/folio/${encodeURIComponent(r.reference_no)}">${esc(r.reference_no)}</a>` },
					{ label: "Mode", key: "mode_of_payment" },
					{ label: "Cashier", render: (r) => esc(r.cashier || "") },
					{ label: "Amount", num: true, render: (r) => `<span style="${r.payment_type === "Pay" ? "color:var(--ooo)" : ""}">${r.payment_type === "Pay" ? "−" : ""}${money(r.paid_amount)}</span>` },
				],
				d.rows, { empty: "No payments in this period" });
		};
		$("#p-f").onchange = (e) => ((q.from_date = e.target.value), load());
		$("#p-t").onchange = (e) => ((q.to_date = e.target.value), load());
		$("#p-m").onchange = (e) => ((q.mode_of_payment = e.target.value), load());
		$("#p-ref") && ($("#p-ref").onclick = async () => {
			const credits = (await api(FO + "list_folios", { status: "" })).filter((f) => f.outstanding_balance < -0.01);
			if (!credits.length) return toast("No folio has a credit to refund", "err");
			formModal("Refund guest credit", [
				{ name: "folio", label: "Folio", type: "select", full: true, options: credits.map((f) => ({ value: f.name, label: `${f.name} · ${f.guest_name || f.company} · credit ${money(-f.outstanding_balance)}` })) },
				{ name: "amount", label: "Amount", type: "number", step: "0.01", required: true },
				{ name: "mode_of_payment", label: "Paid by", type: "select", options: S.boot.modes_of_payment, value: S.boot.modes_of_payment.includes("Cash") ? "Cash" : S.boot.modes_of_payment[0] },
				{ name: "hotel_reception", label: "Reception", type: "select", options: S.boot.receptions },
				{ name: "reason", label: "Reason", full: true },
			], "Issue refund", async (v) => {
				const pe = await api(CON + "refund", v);
				toast("Refund " + pe + " recorded", "ok");
				load();
			});
		});
		await load();
	};

	// ================================================================== NIGHT AUDIT & EOD
	routes.audit = async function () {
		const date = S.date;
		const eod = await api(CON + "end_of_day", { date });
		const sup = S.boot.is_supervisor;
		main.innerHTML = `${page("Night Audit & End of Day", fdate(date), `<button class="fo-btn" onclick="window.print()">Print EOD</button>${sup ? `<button class="fo-btn fo-btn-primary" id="na-run">Run night audit…</button>` : ""}`)}
			<div class="stats">
				<div class="stat accent"><div class="l">Occupancy</div><div class="v">${eod.occupancy.occupancy_pct}%</div></div>
				<div class="stat"><div class="l">Room revenue</div><div class="v" style="font-size:19px">${money(eod.occupancy.room_revenue)}</div></div>
				<div class="stat"><div class="l">ADR</div><div class="v" style="font-size:19px">${money(eod.occupancy.adr)}</div></div>
				<div class="stat"><div class="l">Charges posted</div><div class="v" style="font-size:19px">${money(eod.charges_total)}</div></div>
				<div class="stat"><div class="l">Payments (net)</div><div class="v" style="font-size:19px">${money(eod.payments_total)}</div></div>
				<div class="stat"><div class="l">Arrivals / Departures / No-shows</div><div class="v" style="font-size:19px">${eod.arrivals} / ${eod.departures} / ${eod.no_shows}</div></div>
			</div>
			<div class="grid g3">
				<div class="card"><div class="card-h"><h3>Charges by item</h3></div><div class="card-b flush">${table([{ label: "Item", render: (c) => esc(c.description || c.item) }, { label: "Lines", num: true, key: "line_count" }, { label: "Amount", num: true, render: (c) => money(c.amount) }], eod.charges, { empty: "No charges" })}</div></div>
				<div class="card"><div class="card-h"><h3>Payments by mode</h3></div><div class="card-b flush">${table([{ label: "Mode", key: "m" }, { label: "Amount", num: true, render: (r) => money(r.v) }], Object.entries(eod.payments_by_mode).map(([m, v]) => ({ m, v })), { empty: "No payments" })}</div></div>
				<div class="card"><div class="card-h"><h3>Payments by cashier</h3></div><div class="card-b flush">${table([{ label: "Cashier", key: "m" }, { label: "Amount", num: true, render: (r) => money(r.v) }], Object.entries(eod.payments_by_cashier).map(([m, v]) => ({ m, v })), { empty: "No payments" })}</div></div>
			</div>
			<div class="card mt"><div class="card-h"><h3>Invoices submitted</h3></div><div class="card-b flush" id="na-inv"></div></div>`;
		$("#na-inv").innerHTML = table([{ label: "Invoice", key: "name" }, { label: "Customer", key: "customer_name" }, { label: "Total", num: true, render: (r) => money(r.grand_total) }, { label: "Outstanding", num: true, render: (r) => money(r.outstanding_amount) }], eod.invoices, { click: true, empty: "None" });
		bindRows($("#na-inv"), eod.invoices, (r) => go("#/invoice/" + encodeURIComponent(r.name)));
		$("#na-run") && ($("#na-run").onclick = async () => {
			const p = await api(CON + "audit_preview");
			const ok = await confirmBox("Run night audit now", `
				<p style="margin-top:0">${esc(p.scheduled_note)}</p>
				<dl class="kv"><dt>Room charges</dt><dd>${p.to_charge.length} room(s) will be charged for ${fdate(p.date)} (${p.already_charged} already charged)</dd>
				<dt>No-shows</dt><dd>${p.no_shows.length ? `<b style="color:var(--ooo)">${p.no_shows.length} reservation(s) will be CANCELLED</b>: ${p.no_shows.map((n) => esc(n.name + " (" + n.room + ")")).join(", ")}` : "none"}</dd>
				<dt>Overstays</dt><dd>${p.overstays.length ? `${p.overstays.length} in-house guest(s) past departure will be extended` : "none"}</dd></dl>`, "Run audit", "fo-btn-primary");
			if (!ok) return;
			const r = await api(CON + "run_audit");
			toast(`Night audit done: ${r.posted} room charge(s) posted${r.errors.length ? `, ${r.errors.length} error(s) – see Error Log` : ""}`, r.errors.length ? "err" : "ok");
			refreshCounts();
			routes.audit();
		});
	};

	// ================================================================== REPORTS
	routes.reports = async function () {
		const q = { from_date: addDays(S.date, -6), to_date: S.date };
		main.innerHTML = `${page("Reports", "Occupancy, revenue and agent production", `<button class="fo-btn" onclick="window.print()">Print</button>`)}
			<div class="toolbar"><label class="muted">From <input class="inp" type="date" id="r-f" value="${q.from_date}"></label>
			<label class="muted">To <input class="inp" type="date" id="r-t" value="${q.to_date}"></label>
			<div class="chips">${[["7 days", 6], ["30 days", 29], ["90 days", 89]].map(([l, n]) => `<button class="chip" data-n="${n}">${l}</button>`).join("")}</div></div>
			<div id="r-body"></div>`;
		const load = async () => {
			const r = await api(CON + "report", q);
			const s = r.summary;
			const maxRev = Math.max(1, ...r.days.map((d) => d.room_revenue));
			$("#r-body").innerHTML = `<div class="stats">
				<div class="stat accent"><div class="l">Occupancy</div><div class="v">${s.occupancy_pct}%</div></div>
				<div class="stat"><div class="l">Room nights</div><div class="v">${s.room_nights}</div></div>
				<div class="stat"><div class="l">Room revenue</div><div class="v" style="font-size:19px">${money(s.room_revenue)}</div></div>
				<div class="stat"><div class="l">ADR</div><div class="v" style="font-size:19px">${money(s.adr)}</div></div>
				<div class="stat"><div class="l">RevPAR</div><div class="v" style="font-size:19px">${money(s.revpar)}</div></div>
				<div class="stat"><div class="l">Other revenue</div><div class="v" style="font-size:19px">${money(s.other_revenue)}</div></div></div>
				<div class="card"><div class="card-h"><h3>Daily</h3></div><div class="card-b flush" style="max-height:420px;overflow:auto">${table([
					{ label: "Date", render: (d) => fdate(d.date) },
					{ label: "Occupied", num: true, render: (d) => `${d.occupied} / ${d.rooms}` },
					{ label: "Occ %", num: true, render: (d) => d.occupancy_pct + "%" },
					{ label: "Room revenue", render: (d) => `<div style="display:flex;align-items:center;gap:8px"><div style="height:8px;border-radius:4px;background:var(--brass);width:${Math.round((d.room_revenue / maxRev) * 160)}px"></div>${money(d.room_revenue)}</div>` },
					{ label: "ADR", num: true, render: (d) => money(d.adr) },
					{ label: "RevPAR", num: true, render: (d) => money(d.revpar) }], r.days)}</div></div>
				<div class="grid g3 mt">
					<div class="card"><div class="card-h"><h3>Room revenue by type</h3></div><div class="card-b flush">${table([{ label: "Room type", key: "room_type" }, { label: "Stays", num: true, key: "stays" }, { label: "Revenue", num: true, render: (x) => money(x.revenue) }], r.by_room_type, { empty: "None" })}</div></div>
					<div class="card"><div class="card-h"><h3>Other revenue</h3></div><div class="card-b flush">${table([{ label: "Item", key: "item" }, { label: "Amount", num: true, render: (x) => money(x.amount) }], r.other, { empty: "None" })}</div></div>
					<div class="card"><div class="card-h"><h3>Agent production</h3></div><div class="card-b flush">${table([{ label: "Agent", render: (x) => esc(x.agent_name) }, { label: "Bookings", num: true, key: "bookings" }, { label: "Nights", num: true, key: "nights" }, { label: "Commission", num: true, render: (x) => money(x.commission) }], r.agents, { empty: "No agent bookings" })}</div></div>
				</div>`;
		};
		$("#r-f").onchange = (e) => ((q.from_date = e.target.value), load());
		$("#r-t").onchange = (e) => ((q.to_date = e.target.value), load());
		$$("[data-n]", main).forEach((b) => (b.onclick = () => { q.to_date = S.date; q.from_date = addDays(S.date, -+b.dataset.n); $("#r-f").value = q.from_date; $("#r-t").value = q.to_date; load(); }));
		await load();
	};

	// ================================================================== AGENT REQUESTS
	routes.agentreq = async function () {
		let status = "Pending";
		main.innerHTML = `${page("Booking Requests", "From the public booking page, agent links and the agent portal – confirm to create the reservation", `<a class="fo-btn" href="#/online">Online booking settings</a>`)}
			<div class="toolbar"><div class="chips" id="ar-s">${["Pending", "Approved", "Declined", "Cancelled", ""].map((s) => `<button class="chip ${s === "Pending" ? "on" : ""}" data-s="${s}">${s || "All"}</button>`).join("")}</div></div>
			<div class="card"><div class="card-b flush" id="ar-l"></div></div>`;
		const load = async () => {
			const rows = await api(CON + "agent_requests", { status });
			$("#ar-l").innerHTML = table(
				[
					{ label: "Request", render: (r) => `<b>${esc(r.name)}</b><div class="muted">${badge(r.source === "Website" ? "Open" : "Reserved", r.source || "Agent Portal")}${r.agent_name ? " " + esc(r.agent_name) : ""}${r.agent_reference ? " · " + esc(r.agent_reference) : ""}</div>` },
					{ label: "Guest", render: (r) => `<b>${esc(r.guest_name)}</b><div class="muted">${esc(r.guest_phone || "")}${r.guest_email ? "<br>" + esc(r.guest_email) : ""}</div>` },
					{ label: "Stay", render: (r) => `<span class="nowrap">${fdate(r.arrival_date)} → ${fdate(r.departure_date)}</span><div class="muted">${r.nights} night(s) · ${r.adults} ad${r.children ? ", " + r.children + " ch" : ""}</div>` },
					{ label: "Room", render: (r) => `${esc(r.room_type)}${r.board_type ? `<div class="muted">${esc(r.board_type)}</div>` : ""}` },
					{ label: "Total", num: true, render: (r) => `${money(r.total_amount)}${r.booking_agent ? `<div class="muted">comm ${r.commission_percent}%</div>` : ""}` },
					{ label: "Status", render: (r) => `${badge(r.status === "Approved" ? "Confirmed" : r.status === "Declined" ? "Cancelled" : r.status, r.status)}${r.reservation ? `<div><a href="#/res/${esc(r.reservation)}">${esc(r.reservation)}</a></div>` : ""}${r.decline_reason ? `<div class="muted">${esc(r.decline_reason)}</div>` : ""}` },
					{ label: "", cls: "right nowrap", render: (r, i) => (r.status === "Pending" ? `<button class="fo-btn fo-btn-sm fo-btn-ok" data-ap="${esc(r.name)}">Approve</button> <button class="fo-btn fo-btn-sm" data-dc="${esc(r.name)}">Decline</button>` : "") },
				],
				rows, { empty: status ? `No ${status.toLowerCase()} requests` : "No requests" });
			$$("[data-ap]", main).forEach((b) => (b.onclick = () => {
				const r = rows.find((x) => x.name === b.dataset.ap);
				if (!r.free_rooms.length) return toast(`No ${r.room_type} room is free for those dates – decline or offer other dates`, "err");
				formModal("Approve " + r.name, [
					{ type: "html", full: true, html: `<div class="alert alert-info">${esc(r.guest_name)} · ${esc(r.room_type)}${r.board_type ? " · " + esc(r.board_type) : ""} · ${fdate(r.arrival_date)} → ${fdate(r.departure_date)}${r.special_requests ? `<div style="margin-top:6px"><b>Requests:</b> ${esc(r.special_requests)}</div>` : ""}</div>` },
					{ name: "room", label: "Assign room", type: "select", options: r.free_rooms, full: true },
					{ name: "hotel_reception", label: "Reception", type: "select", options: S.boot.receptions, full: true },
				], "Confirm booking", async (v) => {
					const res = await api(CON + "approve_agent_request", { name: r.name, room: v.room, hotel_reception: v.hotel_reception });
					toast("Reservation " + res + " created", "ok");
					refreshCounts();
					load();
				});
			}));
			$$("[data-dc]", main).forEach((b) => (b.onclick = () => formModal("Decline " + b.dataset.dc, [{ name: "reason", label: "Reason (emailed to the guest / agent)", type: "textarea", full: true, required: true }], "Decline", async (v) => {
				await api(CON + "decline_agent_request", { name: b.dataset.dc, reason: v.reason });
				toast("Request declined", "ok");
				refreshCounts();
				load();
			})));
		};
		$$("#ar-s .chip").forEach((c) => (c.onclick = () => { $$("#ar-s .chip").forEach((x) => x.classList.remove("on")); c.classList.add("on"); status = c.dataset.s; load(); }));
		await load();
	};

	// ================================================================== BOOKING AGENTS
	routes.agents = async function () {
		const rows = await api(CON + "agents");
		const sup = S.boot.is_supervisor;
		main.innerHTML = `${page("Booking Agents", `Agents book at <code>${esc(location.origin)}/agent-booking</code>`, sup ? `<button class="fo-btn fo-btn-accent" id="ag-new">＋ New agent</button>` : "")}
			<div class="card"><div class="card-b flush" id="ag-l"></div></div>`;
		$("#ag-l").innerHTML = table(
			[
				{ label: "Agent", render: (r) => `<b>${esc(r.agent_name)}</b><div class="muted">${esc(r.agent_code)}${r.contact_person ? " · " + esc(r.contact_person) : ""}</div>` },
				{ label: "Login / link", render: (r) => `${esc(r.user || "—")}<div class="muted"><a href="/book?agent=${encodeURIComponent(r.agent_code)}" target="_blank">/book?agent=${esc(r.agent_code)}</a></div>` },
				{ label: "Commission", num: true, render: (r) => (r.commission_percent || 0) + "%" },
				{ label: "Bookings", num: true, render: (r) => `${r.bookings}${r.pending ? ` <span class="badge b-reserved">${r.pending} pending</span>` : ""}` },
				{ label: "Status", render: (r) => badge(r.status === "Active" ? "Active" : "Cancelled", r.status) },
				{ label: "", cls: "right nowrap", render: (r) => (sup ? `<button class="fo-btn fo-btn-sm" data-ed="${esc(r.name)}">Edit</button> ${r.user ? `<button class="fo-btn fo-btn-sm" data-pw="${esc(r.name)}">Reset password</button>` : ""}` : "") },
			],
			rows, { empty: "No booking agents yet" });
		const form = (a) => formModal(a ? "Edit agent" : "New booking agent", [
			{ name: "agent_name", label: "Agent / company name", value: a && a.agent_name, required: true },
			{ name: "agent_code", label: "Agent code", value: a && a.agent_code, required: true, placeholder: "e.g. SAFARI01" },
			{ name: "contact_person", label: "Contact person", value: a && a.contact_person },
			{ name: "email", label: "Login email", type: "email", value: a && a.email, required: true, hint: a ? "" : "A login is created and a set-password email is sent (if outgoing email is set up)." },
			{ name: "phone", label: "Phone", value: a && a.phone },
			{ name: "commission_percent", label: "Commission %", type: "number", step: "0.01", value: a ? a.commission_percent : 10 },
			{ name: "status", label: "Status", type: "select", options: ["Active", "Disabled"], value: (a && a.status) || "Active" },
		], "Save", async (v) => {
			if (a) v.name = a.name;
			const out = await api(CON + "save_agent", { data: v });
			toast(out.user ? `Agent saved · login ${out.user} created` : "Agent saved", "ok");
			routes.agents();
		});
		$("#ag-new") && ($("#ag-new").onclick = () => form(null));
		$$("[data-ed]", main).forEach((b) => (b.onclick = () => form(rows.find((r) => r.name === b.dataset.ed))));
		$$("[data-pw]", main).forEach((b) => (b.onclick = async () => {
			if (!(await confirmBox("Reset password", "Set a new random password for this agent? Share it with them securely.", "Reset"))) return;
			const r = await api(CON + "reset_agent_password", { name: b.dataset.pw });
			modal({ title: "New password", body: `<dl class="kv"><dt>Login</dt><dd>${esc(r.user)}</dd><dt>Password</dt><dd><code>${esc(r.password)}</code></dd><dt>Link</dt><dd><code>${esc(location.origin)}/agent-booking</code></dd></dl>`, buttons: [{ label: "Done" }] });
		}));
	};

	// ================================================================== ONLINE BOOKING SETTINGS
	routes.online = async function () {
		if (!S.boot.is_supervisor) {
			main.innerHTML = page("Online Booking") + `<div class="alert alert-warn">Only supervisors can change online booking settings.</div>`;
			return;
		}
		const d = await api(CON + "get_online_booking");
		const s = d.settings;
		const url = location.origin + "/book";
		const embed = `<iframe id="hotel-booking" src="${url}?embed=1" style="width:100%;min-height:720px;border:0" loading="lazy"></iframe>
<script>window.addEventListener("message",function(e){if(e.data&&e.data.type==="hotel-booking-height"){document.getElementById("hotel-booking").style.height=(e.data.height+40)+"px";}});<\/script>`;
		const button = `<a href="${url}" target="_blank" style="display:inline-block;padding:12px 22px;background:#c08a3e;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Book now</a>`;
		main.innerHTML = `${page("Online Booking", "Public booking page – no login needed", `<a class="fo-btn" href="/book" target="_blank">Open booking page ↗</a>`)}
			<div class="grid g-side">
				<div class="card"><div class="card-b">${fieldsHtml([
					{ name: "enabled", label: "Booking page is open to the public", type: "check", value: s.enabled },
					{ name: "show_prices", label: "Show prices", type: "check", value: s.show_prices },
					{ name: "page_title", label: "Page title", value: s.page_title },
					{ name: "notify_email", label: "Notify email (new requests)", type: "email", value: s.notify_email },
					{ name: "intro_text", label: "Intro text", type: "textarea", value: s.intro_text, full: true },
					{ name: "require_email", label: "Require guest email", type: "check", value: s.require_email },
					{ name: "require_phone", label: "Require guest phone", type: "check", value: s.require_phone },
					{ name: "send_guest_emails", label: "Email guests (received / confirmed / declined)", type: "check", value: s.send_guest_emails },
					{ name: "allow_agent_links", label: "Allow agent links (/book?agent=CODE)", type: "check", value: s.allow_agent_links },
					{ name: "max_nights", label: "Max nights per booking", type: "number", value: s.max_nights },
					{ name: "max_advance_days", label: "Book up to (days ahead)", type: "number", value: s.max_advance_days },
					{ name: "allowed_domains", label: "Websites allowed to embed the page (one per line)", type: "textarea", value: s.allowed_domains, full: true, hint: "e.g. https://www.myhotel.co.ke – these sites can show the booking page inside their pages. Linking to it works from anywhere." },
					{ name: "terms", label: "Booking terms (shown to guests)", type: "textarea", value: s.terms, full: true },
				])}
				<div class="fo-modal-f" style="margin:16px -16px -14px;border-radius:0 0 10px 10px"><button class="fo-btn fo-btn-primary" id="ob-save">Save settings</button></div></div></div>
				<div class="grid" style="align-content:start">
					<div class="card"><div class="card-h"><h3>Your booking link</h3></div><div class="card-b"><code style="word-break:break-all">${esc(url)}</code>
						<div class="muted mt" style="font-size:12.5px">Share it on WhatsApp, Instagram, Google Business, email signatures…</div></div></div>
					<div class="card"><div class="card-h"><h3>Embed on your website</h3><div class="right"><button class="fo-btn fo-btn-sm" data-copy="embed">Copy</button></div></div><div class="card-b">
						<textarea class="inp" readonly style="height:120px;width:100%;font-family:var(--mono);font-size:11.5px" id="cp-embed">${esc(embed)}</textarea>
						<div class="muted" style="font-size:12.5px">Add the website to "Websites allowed" first.</div></div></div>
					<div class="card"><div class="card-h"><h3>"Book now" button</h3><div class="right"><button class="fo-btn fo-btn-sm" data-copy="button">Copy</button></div></div><div class="card-b">
						<textarea class="inp" readonly style="height:70px;width:100%;font-family:var(--mono);font-size:11.5px" id="cp-button">${esc(button)}</textarea></div></div>
					<div class="card"><div class="card-h"><h3>Agent links</h3></div><div class="card-b">${d.agents.length ? `<dl class="kv">${d.agents.map((a) => `<dt>${esc(a.agent_name)}</dt><dd><code>${esc(url)}?agent=${esc(a.name)}</code></dd>`).join("")}</dl>` : `<span class="muted">No active agents</span>`}</div></div>
				</div></div>`;
		$$("[data-copy]", main).forEach((b) => (b.onclick = () => { const t = $("#cp-" + b.dataset.copy); t.select(); try { navigator.clipboard.writeText(t.value); } catch (e) { document.execCommand("copy"); } toast("Copied", "ok"); }));
		$("#ob-save").onclick = async () => {
			await api(CON + "save_online_booking", { data: readForm(main) });
			toast("Online booking settings saved", "ok");
			routes.online();
		};
	};

	// ================================================================== KEY CARDS (RFID)
	function encoderOptions() {
		let saved = null;
		try {
			saved = localStorage.getItem("hospitality_rfid.encoder");
		} catch (e) {}
		const encs = S.boot.encoders;
		const def = encs.find((e) => e.name === saved) || encs.find((e) => e.status === "Online") || encs[0];
		return { options: encs.map((e) => ({ value: e.name, label: `${e.name} · ${e.status}` })), value: def && def.name };
	}
	const rememberEncoder = (n) => {
		try {
			localStorage.setItem("hospitality_rfid.encoder", n);
		} catch (e) {}
	};

	async function runBatch(queued, title) {
		// progress modal with polling (works without socket.io)
		return new Promise((resolve) => {
			let done = false,
				rows = queued.jobs.map((j, i) => ({ job: j, status: "Queued", card_seq: i + 1, total_cards: queued.jobs.length }));
			const icon = { Queued: "⏳", Processing: '<span class="spin"></span>', Completed: "✅", Failed: "❌", Cancelled: "⛔" };
			let root = null,
				closeFn = null;
			const paint = () => {
				if (!root) return;
				const cur = rows.find((r) => r.status === "Processing") || rows.find((r) => r.status === "Queued");
				$(".fo-modal-b", root).innerHTML = `<div class="alert alert-info">${done ? "Finished." : cur ? (cur.status === "Queued" ? "Waiting for the encoder… place card " + cur.card_seq + " of " + cur.total_cards + " on it." : "Encoding card " + cur.card_seq + " of " + cur.total_cards + "…") : ""}</div>
					<ul class="progress-list">${rows.map((r) => `<li>${icon[r.status] || ""} <b>Card ${r.card_seq}/${r.total_cards}</b> ${badge(r.status)} ${r.card_uid ? `<code>${esc(r.card_uid)}</code>` : ""} ${r.error ? `<span style="color:var(--ooo)">${esc(r.error)}</span>` : ""}</li>`).join("")}</ul>`;
			};
			modal({
				title,
				body: "",
				buttons: [
					{ label: "Cancel remaining", action: async () => { await api(KC + "cancel_batch", { batch_id: queued.batch_id }); return false; } },
					{ label: "Close", value: true },
				],
				onOpen: (r, c) => {
					root = r;
					closeFn = c;
					paint();
				},
			}).then(() => {
				done = true;
				resolve(rows);
			});
			const poll = async () => {
				if (done) return;
				try {
					rows = await api(KC + "get_batch_status", { batch_id: queued.batch_id }, { quiet: true, silent: true });
				} catch (e) {}
				if (rows.every((r) => ["Completed", "Failed", "Cancelled"].includes(r.status))) {
					done = true;
					paint();
					const ok = rows.filter((r) => r.status === "Completed").length;
					toast(`${ok} of ${rows.length} card(s) done`, ok === rows.length ? "ok" : "err");
					return;
				}
				paint();
				setTimeout(poll, 1200);
			};
			setTimeout(poll, 600);
		});
	}

	async function issueKeysModal(res, mode, note) {
		if (!S.boot.rfid_enabled || !S.boot.encoders.length) return;
		const ctx = await api(KC + "get_ui_context", { reservation: res.name }, { quiet: true });
		const active = (ctx.cards || []).filter((c) => c.status === "Active").length;
		const enc = encoderOptions();
		const titles = { new: "Issue new key cards", duplicate: "Duplicate key card", reencode: "Re-encode cards for new dates" };
		const help = {
			new: `Cards issued now make the lock in room <b>${esc(res.room)}</b> reject all earlier cards.`,
			duplicate: "Adds another card. Existing cards keep working.",
			reencode: "Place each of the guest's current cards on the encoder in turn.",
		};
		let queued = null;
		await formModal(
			titles[mode],
			[
				{ type: "html", full: true, html: `${note ? `<div class="alert alert-warn">${esc(note)}</div>` : ""}<p class="muted" style="margin:0">${help[mode]}</p>` },
				{ name: "encoder", label: "Encoder", type: "select", options: enc.options, value: enc.value, required: true },
				{ name: "count", label: "Number of cards", type: "number", min: 1, value: mode === "new" ? ctx.default_cards : mode === "reencode" ? Math.max(active, 1) : 1, required: true },
				{ name: "valid_to", label: "Valid until", type: "datetime-local", value: (ctx.default_valid_to || "").replace(" ", "T").slice(0, 16), required: true, full: true },
			],
			"Start encoding",
			async (v) => {
				rememberEncoder(v.encoder);
				const q = await api(KC + "issue_guest_cards", {
					reservation: res.name,
					encoder: v.encoder,
					count: v.count,
					valid_to: v.valid_to.replace("T", " ") + ":00",
					override_previous: mode === "new" ? 1 : 0,
					reencode: mode === "reencode" ? 1 : 0,
				});
				queued = q;
				return true;
			}
		);
		if (queued) return runBatch(queued, titles[mode]);
	}

	function keyMenu(res, after) {
		modal({
			title: "Key cards – room " + res.room,
			body: `<div class="grid" style="gap:8px">
				<button class="fo-btn fo-btn-primary" data-k="new">Issue new key <span class="muted" style="color:#c9d3e3">· cancels older cards</span></button>
				<button class="fo-btn" data-k="duplicate">Duplicate key <span class="muted">· extra card</span></button>
				<button class="fo-btn" data-k="reencode">Re-encode for new dates</button>
				<button class="fo-btn" data-k="read">Read a card</button>
				<button class="fo-btn" data-k="erase">Erase / return a card</button></div>`,
			onOpen: (root, close) =>
				$$("[data-k]", root).forEach((b) => (b.onclick = async () => {
					close();
					const k = b.dataset.k;
					if (k === "read") await readCard();
					else if (k === "erase") await eraseCard();
					else await issueKeysModal(res, k);
					setTimeout(after, 300);
				})),
		});
	}

	async function pickEncoder(title) {
		const enc = encoderOptions();
		if (!enc.options.length) {
			toast("No RFID encoders configured", "err");
			return null;
		}
		return formModal(title, [{ name: "encoder", label: "Encoder", type: "select", options: enc.options, value: enc.value, full: true }], "Go", async (v) => (rememberEncoder(v.encoder), v.encoder));
	}

	async function readCard() {
		const encoder = await pickEncoder("Read card");
		if (!encoder) return;
		const q = await api(KC + "read_card", { encoder });
		const rows = await runBatch(q, "Read card");
		const r = rows && rows[0];
		if (!r || r.status !== "Completed" || !r.info) return;
		const L = r.info.lookup || {};
		modal({
			title: "Card " + (r.card_uid || ""),
			body: L.known
				? `<dl class="kv"><dt>Status</dt><dd>${badge(L.status)} ${L.is_valid ? badge("Active", "Valid") : badge("Expired", "Not valid")}</dd>
					<dt>Type</dt><dd>${esc(L.card_type)}</dd><dt>Room</dt><dd>${esc(L.room || "—")}</dd>
					<dt>Holder</dt><dd>${esc(L.guest || L.holder_name || "—")}</dd>
					<dt>Reservation</dt><dd>${L.reservation ? `<a href="#/res/${esc(L.reservation)}">${esc(L.reservation)}</a> (${esc(L.reservation_status)})` : "—"}</dd>
					<dt>Valid</dt><dd>${fdt(L.valid_from)} → ${fdt(L.valid_to)}</dd></dl>`
				: `<div class="alert alert-warn">This card is not registered in ERPNext.</div>`,
			buttons: [{ label: "Close" }],
		});
	}

	async function eraseCard() {
		const encoder = await pickEncoder("Erase / return card");
		if (!encoder) return;
		const q = await api(KC + "erase_card", { encoder });
		await runBatch(q, "Erase card");
	}

	routes.keycards = async function () {
		if (!S.boot.rfid_enabled) {
			main.innerHTML = page("Key Cards") + `<div class="alert alert-warn">RFID key cards are disabled in RFID Lock Settings.</div>`;
			return;
		}
		S.boot.encoders = (await api(FO + "bootstrap")).encoders;
		const recent = await api("frappe.client.get_list", {
			doctype: "Room Key Card",
			fields: ["name", "card_uid", "card_type", "status", "room", "guest", "holder_name", "reservation", "valid_to", "issued_on"],
			order_by: "creation desc",
			limit_page_length: 50,
		});
		main.innerHTML = `${page("Key Cards", "RFID encoders and recently issued cards", `<button class="fo-btn" id="kc-read">Read card</button><button class="fo-btn" id="kc-erase">Erase / return card</button>`)}
			<div class="stats">${S.boot.encoders.map((e) => `<div class="stat"><div class="l">${esc(e.name)}</div><div class="v" style="font-size:16px;margin-top:4px">${badge(e.status)}</div></div>`).join("") || `<div class="alert alert-warn">No encoders. Create one under RFID Encoder in the back office.</div>`}</div>
			<div class="card"><div class="card-h"><h3>Recent cards</h3><div class="right"><a class="fo-btn fo-btn-sm" target="_blank" href="/app/room-key-card">All ↗</a></div></div><div class="card-b flush" id="kc-l"></div></div>`;
		$("#kc-l").innerHTML = table(
			[
				{ label: "UID", render: (c) => `<code>${esc(c.card_uid)}</code>` },
				{ label: "Type", key: "card_type" },
				{ label: "Room", key: "room" },
				{ label: "Holder", render: (c) => esc(c.guest || c.holder_name || "") },
				{ label: "Status", render: (c) => badge(c.status) },
				{ label: "Valid until", render: (c) => fdt(c.valid_to) },
			],
			recent,
			{ click: true, empty: "No cards issued yet" }
		);
		bindRows($("#kc-l"), recent, (c) => (c.reservation ? go("#/res/" + c.reservation) : window.open("/app/room-key-card/" + c.name)));
		$("#kc-read").onclick = readCard;
		$("#kc-erase").onclick = () => eraseCard().then(() => routes.keycards());
	};

	// ------------------------------------------------------------------ helpers for nav highlight of detail pages
	function setActiveAlias(route, navRoute) {
		const orig = setActive;
		setActive = function (r) {
			orig(r === route ? navRoute : r);
		};
	}

	// ------------------------------------------------------------------ boot
	async function start() {
		try {
			S.boot = await api(FO + "bootstrap");
		} catch (e) {
			main.innerHTML = `<div class="alert alert-err">${esc(e.message)}</div>`;
			return;
		}
		S.date = S.boot.today;
		initShell();
		window.addEventListener("hashchange", route);
		refreshCounts();
		route();
	}
	start();
})();
