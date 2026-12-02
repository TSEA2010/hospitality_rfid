# Hospitality RFID

Front Office console and RFID door-lock key cards for
[erpnext_hospitality_core](https://github.com/Gifted87/erpnext_hospitality_core).
This app adds to the core app without modifying it.

## Front Office console: `/front-office`

A receptionist UI with a sidebar and top bar, separate from the ERPNext back office. It reuses
hospitality_core's own methods for check-in/out, cancel, room move, voids, invoices, housekeeping,
tape chart, availability and group check-in/out, so business rules stay in the core.

| Section | What it does |
|---|---|
| Dashboard | Occupancy, in-house, arrivals/departures pending, dirty/OOO rooms, one-click check-in/out, in-house balances due |
| Room Rack | Rooms by floor, coloured by status (vacant, occupied, arrival, due out, dirty, OOO). Click a room to open the stay, book it, or set clean/dirty/OOO. |
| Arrivals · In-House · Departures | Printable lists for the business date |
| New Booking | Find or create a guest, pick dates/type/room (only free rooms are shown), rate plan, discount, bill-to company. Live quote. **Save & check in** for walk-ins. |
| Reservation | Check in/out, change dates, move room, cancel, folio (post charge, take payment, void, invoice, print), guest info, key cards |
| Tape Chart / Availability | 14-day grid (click an empty cell to book); counts by room type |
| Guests · Folios · Groups | Profiles with stay history; open/closed/company folios; group mass check-in/out |
| Housekeeping · Maintenance · Lost & Found | Status board; report issues (optionally take the room out of order); log and claim items |
| Key Cards | Encoder status, read/erase card, recent cards. Issuing cards is prompted after check-in, room move and date changes. |

Also: global search (press `/`), a business-date picker, and mobile layout. Supervisor-only actions
(void, move room, cancel) follow the core's Frontdesk Supervisor rule. Access needs Hospitality User,
Frontdesk Supervisor, Hospitality Manager or System Manager.

**Patches (v0.2)**
- `add_front_office_link`: adds **Front Office** to the desk user menu.
- `grant_front_office_permissions`: Hospitality User gets access to Hotel Room (read/write, for
  housekeeping), Lost and Found Item, Room Rate Plan and Room Key Card. The core ships these as
  System Manager-only. Granted as Custom DocPerm, visible in Role Permission Manager.

**Core issues worked around (no core files changed)**
- `create_folio_payment` hardcodes the company "Edo Heritage Hotel". The console uses
  `front_office.take_payment`, the same flow but with the site's default company. Core refunds are
  untouched.
- Payment Entry needs Account read access, which receptionists don't have. The console posts the
  receipt with elevated rights and records the real cashier on the entry.
- `Lost and Found Item` controller class is misnamed (`LostAndFoundItem`), so the DocType fails to
  load anywhere. Fixed via `override_doctype_class`.
- The core's `Folio Transaction` "after_save" hook never fires (Frappe has no such event). Charges
  posted from the console recalculate the folio explicitly, as the core's room-charge posting does.

Payments need **Hospitality Accounting Settings** filled in, plus a default account on each Mode of
Payment for your company.

## Board rates (v0.3)

- **Board Type** (Room Only, Bed & Breakfast, Half Board, Full Board, All Inclusive are seeded on a site with none)
- **Room Type Board Rates** child table, shown as **Board Rates** on Hotel Room Type (after Default Rate)
- Patch `adopt_board_rate_doctypes` takes over these doctypes on sites where they were first made by
  hand under Hospitality Core. Existing rows are kept. Delete the hand-made folders from the
  hospitality_core app first (see below).

## v0.5: more of the hotel in the Front Office, plus a booking agent portal

**Console additions:**
- **Invoices:** list and detail (lines, advances, payments, outstanding). Supervisors can submit a draft; anyone can print or take payment.
- **Group bookings:** create and manage them, with rooms and a board for the group (a room can override it). Confirming creates the master folio and the reservations. Mass check-in/out.
- **Company accounts:** company master folios, with a statement per company.
- **Payments & refunds:** totals by mode, plus refunds of guest credit (uses your company, unlike the core).
- **Night audit & EOD:** end-of-day summary. "Run night audit" first shows exactly what will be charged, cancelled as no-shows, or extended.
- **Reports:** occupancy, ADR and RevPAR by day, revenue by room type, other revenue, agent production.
- **Agent requests and booking agents:** approve or decline requests; create agents, which also creates their logins.

**Agent portal at `/agent-booking`:** agents log in (Website User, role *Booking Agent*), check availability with board prices and their commission, send booking requests, and track them. The front desk approves a request by assigning a room, which creates the reservation with `booking_agent` and the commission. The guest pays the hotel.

**Core fixes in this version:**
- Group confirmation now gets the reservations' Hotel Reception and the group's board, so confirming no longer fails.
- Front-desk users can create folio invoices without Accounts roles.

## Board-based pricing (v0.4)

Hotel Reservation gets a **Board Type** field, in the back office and in the Front Office console:
- It stays read-only until a Room Type is set, and lists only boards that room type has a rate for.
- It is required on new bookings when the room type has Board Rates.
- The nightly rate is the board's rate on that room type. This applies to the rate preview, the
  check-in charge and night audit. Discounts and complimentary stays still apply on top. Without a
  board, the core rule applies (valid Rate Plan, otherwise Default Rate). A board rate takes
  precedence over a Rate Plan.
- Changing the board on an in-house stay applies from the next night. A room move to a room type
  that doesn't price the board clears it, with a warning.

How: `pricing.py` gives hospitality_core's `night_audit.get_rate()` the reservation's board, during
`process_check_in` (Hotel Reservation class override), `process_single_reservation` (wrapped) and
`get_room_rate` (whitelisted override). Patches are applied in `before_request` / `before_job`.

## RFID key cards

- Issue new, duplicate and re-encoded guest key cards from the **Hotel Reservation** form
- Prompts for cards right after **Check In** and after a **Room Move**
- Check-out and cancel deactivate the guest's cards. A lost card is replaced by a new key that locks out the old one.
- Master, floor, housekeeping and emergency staff cards
- **Read Card** shows the room, guest, reservation and expiry of any card tapped on the encoder
- Full register of every card (**Room Key Card**) and every encoder operation (**RFID Encode Job**)
- `lookup_card(uid)` API, for example to charge the room when the guest taps their key at the POS

## How it works

```
 ERPNext (cloud/server)                          Front-desk PC (Windows)
 ┌──────────────────────────┐   HTTPS (poll)   ┌──────────────────────────┐   USB   ┌──────────┐
 │ Hotel Reservation form   │ ◄──────────────► │ rfid_agent.py            │ ──────► │ Encoder  │
 │  → RFID Encode Job queue │  token auth      │  adapter: vendor DLL/CLI │         └──────────┘
 │  ← result → Room Key Card│                  └──────────────────────────┘
 └──────────────────────────┘
```

Lock encoders are driven by vendor SDKs, which usually run only on Windows and need the USB
device on the same machine. ERPNext therefore never talks to the encoder directly. It queues a
job, the agent on the desk PC picks it up within about 1.5 s, encodes the card and reports back.
The clerk sees live progress ("Place card 2 of 2 on the encoder…"), with a polling fallback if
socket.io is blocked. The agent only makes **outbound** HTTPS calls, so no port forwarding or VPN
is needed.

### Important: offline locks cannot be revoked remotely

Most hotel RFID locks are standalone and have no network connection. "Deactivate" in ERPNext
updates the register. The door itself stops accepting a card when:

1. the card's **expiry time** passes (set from the departure date plus the expiry time and grace minutes), or
2. a newer **"new key"** guest card is used on that lock. Lock systems use this to cancel older cards.

So:

| Situation | What to do |
|---|---|
| Check-in | **Issue New Key**. Earlier guests' cards stop working once the new card is used on the door. |
| Extra card for the same guest | **Duplicate Key**. Existing cards keep working. |
| Lost card | Mark it **Lost**, then **Issue New Key** for *all* the guest's cards |
| Stay extended | **Re-encode for New Dates** (the button appears automatically) |
| Room move | Old cards are deactivated automatically, and you are prompted to issue a new key for the new room |
| Check-out | Cards are deactivated. Collect them and use **Erase / Return Card**. |

## Install (ERPNext side)

```bash
cd ~/frappe-bench
bench get-app https://github.com/<you>/hospitality_rfid   # or copy the folder into apps/
bench --site <site> install-app hospitality_rfid
bench --site <site> migrate
bench build --app hospitality_rfid && bench restart
# open https://<site>/front-office
```

Requires `hospitality_core`. Tested on Frappe/ERPNext v15 (console tested in Chrome, desktop + mobile).

### Setup

1. **RFID Lock Settings**: card expiry time on departure day, grace minutes, cards per check-in, and other options.
2. **Hotel Room → Door Lock section**: set **Lock Room Code** to the room number *as programmed into
   the lock*. It defaults to the room number. Building and floor are also set here.
3. Create a user such as `rfid-agent@hotel` with only the **RFID Agent** role, then generate API keys for it.
4. **RFID Encoder**: one record per encoder, for example `Front Desk 1`. Optionally bind it to the agent user.

## Install (front-desk PC)

1. Install Python 3.10+ for Windows. Use **32-bit Python** if the vendor DLL is 32-bit.
2. Copy the `agent/` folder to, for example, `C:\rfid_agent\`.
3. Copy `config.example.ini` to `config.ini`, then fill in the URL, API key/secret, encoder name and adapter.
4. Test: `python rfid_agent.py --test`. It checks the login, opens the encoder and reads a card.
5. Run it as a service with [NSSM](https://nssm.cc):
   `nssm install HotelRFIDAgent "C:\Python311\python.exe" "C:\rfid_agent\rfid_agent.py"`
   Close the vendor's own front-desk software first. Only one program can hold the encoder.

### Adapters

| adapter | Use for |
|---|---|
| `simulator` | Trying out the whole flow with no hardware |
| `pcsc` | ACR122U/Omnikey readers: reads card UIDs only (Read Card, POS tap). Can't write lock data. |
| `vendor_cli` | The vendor ships an encoder exe, or you wrap the SDK in a small program. Command templates go in config.ini. |
| `vendor_dll` | Calls the vendor SDK DLL directly via ctypes. **Fill in the 4 TODO methods** from your SDK manual. |

The function names, argument order, date format and hotel/system code all differ by lock brand
and SDK version, so the vendor-specific part is limited to one adapter file. Ask the lock supplier
for the **SDK / DLL and its manual**, plus the **hotel (system) code** your locks were installed with.

## API

| Method | Who |
|---|---|
| `hospitality_rfid.api.keycards.issue_guest_cards(reservation, encoder, count, valid_to, override_previous, reencode)` | Front desk |
| `hospitality_rfid.api.keycards.read_card(encoder)` / `erase_card(encoder)` | Front desk |
| `hospitality_rfid.api.keycards.issue_staff_card(encoder, card_type, holder_name, valid_to, …)` | Supervisor |
| `hospitality_rfid.api.keycards.report_lost(key_card)` / `revoke_card(key_card)` | Front desk / Supervisor |
| `hospitality_rfid.api.keycards.lookup_card(uid)` | Front desk, POS |
| `hospitality_rfid.api.agent.heartbeat / claim_job / job_progress / complete_job` | Agent (RFID Agent role) |

## Notes on the core app

`hospitality_core` changes the reservation status with `db_set` on check-out and cancel, and
`process_room_move` uses `frappe.db.set_value`, so `doc_events` never fire for those. This app wraps
the three whitelisted endpoints with `override_whitelisted_methods`: it calls the original first,
then handles the cards. If the core app renames those methods, update `hooks.py`.
