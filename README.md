# BloodHub Chitral — live multi-user application

This project replaces the earlier browser-only prototype. It is a deployable web application with a shared Supabase database, verified phone OTP accounts, server-side blood-group matching, donor acceptance, patient updates, optional browser push, and optional SMS alerts.

**It is not live until you connect your own Supabase project, configure an SMS provider, set the deployment secrets, and deploy the server.** No accounts, donor records, SMS credentials, or patient data are bundled with this project.

## What the live application does

- Phone-number sign-up and sign-in through Supabase Auth SMS OTP.
- One profile per verified account, with blood group, city, area and donor availability.
- Donors explicitly opt into the donor directory, can turn availability off, and separately opt into direct SMS alerts.
- A requester can enter the patient's name (pre-filled from their profile) and posts using their own verified phone number as the contact person; that number is not shown in public request listings.
- The server checks the red-cell ABO/Rh compatibility map and finds available, opted-in donors in the request city.
- Donors are ranked by exact group, same area, and then straight-line distance when both people have shared coordinates.
- Every compatible donor receives an in-app notification. Optional Web Push and Twilio SMS send alerts to devices/phones.
- A donor must explicitly accept. A database function locks the request so only one donor can accept it; the patient is then notified and can see the donor's contact number.
- The request owner can cancel an open request or mark a matched request fulfilled. The suggested first-ranked donor is only a recommendation; the patient is not marked matched until a donor explicitly accepts.
- Voice announcements can be enabled in the open website tab. Web Push/SMS can reach a donor when the tab is closed.
- Contact numbers and exact coordinates are not shown in the public donor directory.

## Important limitations and medical safety

1. Compatibility is an **initial red-cell ABO/Rh screening aid only**. It is not a transfusion decision or donor-eligibility check. Hospital blood-bank staff must verify the patient's sample, antibodies, component type, donor eligibility and crossmatch. Plasma and platelet compatibility differ.
2. A donor's availability is self-reported. BloodHub does not medically certify donors, reserve blood, dispatch people, or guarantee that a donor will attend.
3. Distance is a straight-line estimate when both the donor and request owner have voluntarily shared coordinates. It is **not** a road distance or travel-time estimate. Use a separately configured routing/maps service for driving ETA.
4. Voice alerts work while the website is open and the user has enabled voice alerts. Background alerts use browser Web Push or SMS, depending on which services the operator configures; browsers do not permit reliable spoken announcements from a closed service worker.
5. SMS OTP and optional SMS notifications may incur charges. Configure usage limits and abuse prevention with the SMS provider.
6. Before public launch, the operator must publish a real privacy policy, retention schedule, abuse/reporting contact, and the legal notices applicable to the organisation and region. Do not use this service as a substitute for emergency medical services.

## Requirements

- Node.js 20.19+ (Node 22 LTS recommended).
- A Supabase project.
- An SMS provider configured in Supabase Auth for phone OTP (for example, Twilio, Vonage, MessageBird or another provider supported by Supabase in your region).
- A deployment host with HTTPS. The included Render configuration uses an always-on paid web-service tier by default; a sleeping/free service is not recommended for urgent donor alerts.
- Optional: VAPID keys for Web Push; Twilio Messaging credentials for direct SMS alerts beyond OTP.

## 1. Supabase project (already created)

The connected Supabase project is **Bloodhub chitral** (`shlainqrnvaqksqgaebb`) in Mumbai (`ap-south-1`). The baseline schema and security hardening migrations have already been applied and verified. The four tables are present with row-level security enabled; no sample patient or donor records were inserted.

1. In **Authentication → Providers**, enable **Phone**.
2. Configure an SMS provider in Supabase Auth and test a real OTP to a phone number you control. Supabase phone OTP requires a configured SMS provider; the application cannot send OTP messages on its own.
3. The database schema is already installed. Do not rerun `sql/001_schema.sql` unless you are creating a separate clean project.
4. In **Project Settings → API**, the Project URL and public publishable key are prefilled in `.env.example`. Get the private service-role key separately and keep it only in the Render server environment; never commit it to GitHub.
5. In **Authentication → URL Configuration**, set your final website URL as an allowed site URL after you deploy it.

The SQL enables row-level security, creates the tables and indexes, adds the donor-acceptance transaction, and enables Realtime for the notification table.

## 2. Configure the application

Copy `.env.example` to `.env` and fill in:

```env
SUPABASE_URL=https://shlainqrnvaqksqgaebb.supabase.co
SUPABASE_ANON_KEY=sb_publishable_j2QibEwskK0p4KiqDEjf8w_9Vbt40k6
SUPABASE_SERVICE_ROLE_KEY=PASTE_PRIVATELY_IN_RENDER
VITE_SUPABASE_URL=https://shlainqrnvaqksqgaebb.supabase.co
VITE_SUPABASE_ANON_KEY=sb_publishable_j2QibEwskK0p4KiqDEjf8w_9Vbt40k6
APP_ORIGIN=http://localhost:3000
PORT=3000
```

The `VITE_` values are public browser credentials. **Never put `SUPABASE_SERVICE_ROLE_KEY` in a `VITE_` variable or browser file.**

### Optional Web Push

Generate keys on your computer:

```bash
npx web-push generate-vapid-keys
```

Add the generated public/private values to `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`. Set `VAPID_SUBJECT` to a working contact address such as `mailto:admin@your-domain.com`. The private key must remain server-only. Donors must enable browser notifications from inside BloodHub.

### Optional direct SMS alerts

Configure a Twilio Messaging sender, then add:

```env
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=+1...
SMS_ALERT_LIMIT=25
```

This is separate from the SMS provider configured for Supabase Auth OTP. The application sends concise SMS donor alerts when a requester posts a blood need and sends the request contact a text when a donor accepts. By default, a request sends SMS to at most 25 ranked donors (`SMS_ALERT_LIMIT`); in-app alerts and configured Web Push can still reach all compatible donors. Twilio messaging charges and country/number restrictions apply.

## 3. Run locally

```bash
npm install
npm test
npm run build
npm start
```

Open `http://localhost:3000`.

For live front-end development, run the API and Vite in two terminals:

```bash
# Terminal 1
npm start

# Terminal 2
npm run dev
```

Then open `http://localhost:5173`. Vite proxies `/api` calls to the Express server on port 3000.

## 4. Deploy to Render

1. Create an empty private GitHub repository named `bloodhub-chitral`, then upload/push this project to its root. The connected GitHub account currently has no repositories, so this manual repository creation is required before Render can deploy.
2. In Render, create a **Blueprint** and select the repository (or create a Node web service manually).
3. Use build command `npm install && npm run build` and start command `npm start`.
4. Add the environment variables listed in `.env.example` in the Render dashboard. Set the `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` variables before the build because Vite embeds those public values into the built browser bundle.
5. After Render assigns the website URL, set `APP_ORIGIN` and add the same URL to Supabase Auth's allowed site URL.
6. Confirm `/api/health` returns `{ "ok": true }`, register a test phone, verify its OTP, create a donor test account, and test a request end-to-end using two separate phones/browsers.
7. Test push notifications on HTTPS and test SMS to actual supported mobile numbers before sharing the website publicly.

The included `render.yaml` sets an always-on paid Render service. For a temporary test deployment, you can choose a free tier in the dashboard, but a sleeping service is not appropriate for a time-critical donor network.

## 5. Before sharing the public link

- Replace the privacy and safety wording with the operator's real organisation/contact details and a legally reviewed privacy policy.
- Confirm that donor consent, account removal, data retention, complaint handling and moderation processes meet local requirements.
- Verify all request and notification flows with test accounts, including two donors attempting to accept one request at the same time.
- Test SMS costs and rate limits. Add CAPTCHA/bot protection to the OTP flow in Supabase Auth.
- Ask a qualified blood-bank professional to review the compatibility workflow and public wording. Do not let the website authorize a transfusion.
- Set up monitoring, backups, alerting and a support contact.

## Project layout

```text
bloodhub_chitral_live/
  index.html
  src/main.js               # browser app, Supabase OTP and Realtime client
  src/styles.css            # responsive interface
  server/index.js           # authenticated API and notification dispatch
  server/matching.js        # red-cell compatibility and donor ranking
  sql/001_schema.sql        # schema, RLS, indexes and atomic donor acceptance
  public/sw.js              # Web Push service worker
  public/manifest.webmanifest
  public/assets/            # BloodHub logo and Chitral hero artwork
  test/matching.test.js     # matching tests
  .env.example
  render.yaml
```
