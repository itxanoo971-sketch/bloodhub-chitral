# BloodHub Chitral

A community-driven blood donation platform designed to connect patients in need of blood with available donors across Chitral, Pakistan.

## Features
- Donor and patient registration
- Emergency blood requests
- ABO/Rh red-cell compatibility matching
- Location-aware donor discovery
- Notifications and optional push/SMS integrations

## Requirements
- Node.js 20.19 or newer
- A Supabase project

## Local setup
1. Copy `.env.example` to `.env`.
2. Fill in the required Supabase and optional integration settings. Never commit `.env` or secret keys.
3. Install dependencies with `npm install`.
4. Run the development server with `npm run dev`.

For production, configure the environment variables described in `.env.example` and use `npm start`.

## Important
Blood-group compatibility in this application is a preliminary matching aid only. It does not replace clinical screening, laboratory testing, or a medical crossmatch.
