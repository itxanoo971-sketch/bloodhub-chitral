import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { createClient } from '@supabase/supabase-js';
import webPush from 'web-push';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compatibleDonorGroups, rankDonors, haversineKm, BLOOD_GROUPS } from './matching.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const app = express();
const PORT = Number(process.env.PORT || 3000);
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const APP_ORIGIN = process.env.APP_ORIGIN || '';
const pushConfigured = Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
const smsConfigured = Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER);
const smsAlertLimit = Math.max(0, Math.min(100, Number(process.env.SMS_ALERT_LIMIT || 25)));

if (SUPABASE_URL && SERVICE_ROLE_KEY) {
  // Service-role key is server-only. Never expose it through Vite or browser code.
  app.locals.supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}
if (pushConfigured) {
  webPush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", 'https://*.supabase.co', 'wss://*.supabase.co'],
      workerSrc: ["'self'"],
      manifestSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (APP_ORIGIN && origin === APP_ORIGIN) {
    res.setHeader('Access-Control-Allow-Origin', APP_ORIGIN);
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
const writeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: 'draft-8', legacyHeaders: false });

function apiReady(req, res, next) {
  if (!req.app.locals.supabase) {
    return res.status(503).json({ error: 'Server is not configured. Add the Supabase environment variables before publishing.' });
  }
  next();
}

async function requireUser(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return res.status(401).json({ error: 'Please sign in with your verified phone number.' });
    const { data, error } = await req.app.locals.supabase.auth.getUser(token);
    if (error || !data?.user) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    req.user = data.user;
    next();
  } catch (error) {
    next(error);
  }
}

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const GROUP_SET = new Set(BLOOD_GROUPS);
const cleanText = (value, max = 160) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const validCoord = (v, min, max) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : null;
const isUuid = value => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value || '');
const phoneFromUser = user => typeof user.phone === 'string' ? user.phone : '';

async function getProfile(db, userId) {
  const { data, error } = await db.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (error) throw error;
  return data;
}

async function sendPushToUser(db, userId, payload) {
  if (!pushConfigured) return { sent: 0 };
  const { data: subscriptions, error } = await db
    .from('push_subscriptions').select('id, endpoint, subscription').eq('user_id', userId);
  if (error) {
    console.error('Push subscription lookup failed:', error.message);
    return { sent: 0 };
  }
  let sent = 0;
  await Promise.all((subscriptions || []).map(async item => {
    try {
      await webPush.sendNotification(item.subscription, JSON.stringify(payload), { TTL: 3600, urgency: 'high' });
      sent += 1;
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        await db.from('push_subscriptions').delete().eq('id', item.id);
      } else {
        console.error('Web push delivery failed:', error.message);
      }
    }
  }));
  return { sent };
}


async function sendSmsToUser(db, userId, message) {
  if (!smsConfigured) return { sent: false };
  const { data: profile, error } = await db.from('profiles').select('phone,sms_alert_consent').eq('id', userId).maybeSingle();
  if (error || !profile?.phone || !profile.sms_alert_consent) return { sent: false };
  const account = process.env.TWILIO_ACCOUNT_SID;
  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${account}/Messages.json`;
  const body = new URLSearchParams({ To: profile.phone, From: process.env.TWILIO_FROM_NUMBER, Body: message });
  const auth = Buffer.from(`${account}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (!response.ok) {
      const detail = await response.text();
      console.error('SMS delivery failed:', response.status, detail.slice(0, 500));
      return { sent: false };
    }
    return { sent: true };
  } catch (error) {
    console.error('SMS delivery error:', error.message);
    return { sent: false };
  }
}

async function sendAlertsToUser(db, userId, pushPayload, smsMessage, options = {}) {
  const tasks = [sendPushToUser(db, userId, pushPayload)];
  if (options.sendSms !== false) tasks.push(sendSmsToUser(db, userId, smsMessage));
  await Promise.all(tasks);
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'BloodHub Chitral API', configured: Boolean(SUPABASE_URL && SERVICE_ROLE_KEY) }));
app.get('/api/config', (_req, res) => res.json({ pushEnabled: pushConfigured, smsEnabled: smsConfigured, vapidPublicKey: pushConfigured ? process.env.VAPID_PUBLIC_KEY : null }));

app.use('/api', apiReady);
app.get('/api/profile', requireUser, asyncRoute(async (req, res) => {
  const profile = await getProfile(req.app.locals.supabase, req.user.id);
  return res.json({ profile });
}));

app.put('/api/profile', authLimiter, requireUser, asyncRoute(async (req, res) => {
  const name = cleanText(req.body.full_name, 90);
  const area = cleanText(req.body.area, 100);
  const city = cleanText(req.body.city || 'Chitral', 80);
  const group = cleanText(req.body.blood_group, 4).toUpperCase();
  const phone = phoneFromUser(req.user);
  if (name.length < 2 || area.length < 1 || city.length < 2 || !GROUP_SET.has(group)) {
    return res.status(400).json({ error: 'Enter your name, city, area and a valid blood group.' });
  }
  if (!phone) return res.status(400).json({ error: 'Your account must have a verified phone number.' });
  const donorVisible = Boolean(req.body.donor_visible);
  const available = Boolean(req.body.available) && donorVisible;
  const smsAlertConsent = Boolean(req.body.sms_alert_consent);
  const latitude = validCoord(req.body.latitude, -90, 90);
  const longitude = validCoord(req.body.longitude, -180, 180);
  const lastDonationDate = req.body.last_donation_date ? cleanText(req.body.last_donation_date, 10) : null;
  const { data, error } = await req.app.locals.supabase.from('profiles').upsert({
    id: req.user.id,
    full_name: name,
    phone,
    blood_group: group,
    city,
    area,
    latitude,
    longitude,
    available,
    donor_visible: donorVisible,
    sms_alert_consent: smsAlertConsent,
    last_donation_date: lastDonationDate
  }, { onConflict: 'id' }).select('*').single();
  if (error) throw error;
  return res.json({ profile: data });
}));

app.get('/api/dashboard', requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const [profile, requestsResult, notificationsResult] = await Promise.all([
    getProfile(db, req.user.id),
    db.from('blood_requests').select('id,patient_name,blood_group,units,hospital,city,area,latitude,longitude,needed_by,notes,status,matched_donor_id,recommended_donor_id,created_at')
      .eq('created_by', req.user.id).order('created_at', { ascending: false }).limit(30),
    db.from('notifications').select('id,actor_id,request_id,type,status,title,body,created_at')
      .eq('recipient_id', req.user.id).order('created_at', { ascending: false }).limit(50)
  ]);
  if (requestsResult.error) throw requestsResult.error;
  if (notificationsResult.error) throw notificationsResult.error;
  const donorProfileIds = [...new Set((requestsResult.data || []).flatMap(r => [r.matched_donor_id, r.recommended_donor_id]).filter(Boolean))];
  let donorsById = {};
  if (donorProfileIds.length) {
    const { data, error } = await db.from('profiles').select('id,full_name,phone,blood_group,city,area,latitude,longitude').in('id', donorProfileIds);
    if (error) throw error;
    donorsById = Object.fromEntries((data || []).map(d => [d.id, d]));
  }
  const mine = (requestsResult.data || []).map(r => {
    const donor = r.matched_donor_id ? donorsById[r.matched_donor_id] || null : null;
    const distanceKm = donor ? haversineKm(r.latitude, r.longitude, donor.latitude, donor.longitude) : null;
    const recommended = r.recommended_donor_id ? donorsById[r.recommended_donor_id] || null : null;
    return { ...r, distance_km: distanceKm,
      matched_donor: donor ? { id: donor.id, full_name: donor.full_name, phone: donor.phone, blood_group: donor.blood_group, city: donor.city, area: donor.area } : null,
      recommended_donor: recommended ? { id: recommended.id, full_name: recommended.full_name, blood_group: recommended.blood_group, city: recommended.city, area: recommended.area } : null
    };
  });
  return res.json({ profile, requests: mine, notifications: notificationsResult.data || [] });
}));

app.get('/api/feed', requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const profile = await getProfile(db, req.user.id);
  if (!profile) return res.status(409).json({ error: 'Complete your profile first.' });
  const { data, error } = await db.from('blood_requests')
    .select('id,blood_group,units,hospital,city,area,needed_by,status,created_at')
    .eq('status', 'open').ilike('city', profile.city).order('needed_by', { ascending: true }).limit(100);
  if (error) throw error;
  return res.json({ requests: data || [] });
}));

app.get('/api/donors', requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const profile = await getProfile(db, req.user.id);
  if (!profile) return res.status(409).json({ error: 'Complete your profile first.' });
  const { data, error } = await db.from('profiles')
    .select('id,full_name,blood_group,city,area,latitude,longitude,updated_at')
    .eq('available', true).eq('donor_visible', true).ilike('city', profile.city).neq('id', req.user.id).limit(500);
  if (error) throw error;
  let donors = data || [];
  const requestedGroup = cleanText(req.query.for, 4).toUpperCase();
  if (GROUP_SET.has(requestedGroup)) {
    donors = rankDonors(donors.map(d => ({ ...d, available: true })), requestedGroup, profile);
  }
  return res.json({ donors: donors.map(d => ({
    id: d.id, full_name: d.full_name, blood_group: d.blood_group, city: d.city, area: d.area,
    distance_km: d.distanceKm ?? null, same_area: d.sameArea ?? false,
    exact_group: d.exactGroup ?? false, location_available: d.latitude !== null && d.longitude !== null
  })) });
}));

app.post('/api/requests', writeLimiter, requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const profile = await getProfile(db, req.user.id);
  if (!profile) return res.status(409).json({ error: 'Complete your profile before posting a request.' });
  const patientName = cleanText(req.body.patient_name, 90);
  const bloodGroup = cleanText(req.body.blood_group, 4).toUpperCase();
  const hospital = cleanText(req.body.hospital, 160);
  const area = cleanText(req.body.area || profile.area, 100);
  const city = cleanText(req.body.city || profile.city, 80);
  const units = Number(req.body.units || 1);
  const neededBy = new Date(req.body.needed_by);
  const notes = cleanText(req.body.notes, 700);
  const latitude = validCoord(req.body.latitude, -90, 90);
  const longitude = validCoord(req.body.longitude, -180, 180);
  if (patientName.length < 2 || !GROUP_SET.has(bloodGroup) || hospital.length < 2 || area.length < 1 || city.length < 2 || !Number.isInteger(units) || units < 1 || units > 10 || Number.isNaN(neededBy.getTime())) {
    return res.status(400).json({ error: 'Complete the patient name, hospital, area, blood group, units and required-by time.' });
  }
  if (neededBy.getTime() < Date.now() - 60 * 60 * 1000 || neededBy.getTime() > Date.now() + 31 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Choose a required-by time within the next 30 days.' });
  }
  const row = {
    created_by: req.user.id,
    patient_name: patientName,
    blood_group: bloodGroup,
    units,
    hospital,
    city,
    area,
    contact_phone: profile.phone,
    latitude,
    longitude,
    needed_by: neededBy.toISOString(),
    notes: notes || null,
    status: 'open'
  };
  const { data: request, error: insertError } = await db.from('blood_requests').insert(row).select('id,blood_group,units,hospital,city,area,needed_by,status,created_at').single();
  if (insertError) throw insertError;

  const eligibleGroups = compatibleDonorGroups(bloodGroup);
  const { data: donorRows, error: donorError } = await db.from('profiles')
    .select('id,full_name,blood_group,city,area,latitude,longitude,available,donor_visible')
    .eq('available', true).eq('donor_visible', true).ilike('city', city).in('blood_group', eligibleGroups).neq('id', req.user.id).limit(1000);
  if (donorError) throw donorError;
  const ranked = rankDonors(donorRows || [], bloodGroup, { area, latitude, longitude });
  const recommendedDonorId = ranked[0]?.id || null;
  if (recommendedDonorId) {
    const { error: recommendationError } = await db.from('blood_requests').update({ recommended_donor_id: recommendedDonorId }).eq('id', request.id);
    if (recommendationError) throw recommendationError;
  }
  const now = new Date().toISOString();
  const alertRows = ranked.map(d => ({
    recipient_id: d.id,
    request_id: request.id,
    type: 'blood_match',
    status: 'pending',
    title: `Blood request: ${bloodGroup}`,
    body: `A patient at ${hospital}, ${city} needs ${bloodGroup} blood. Please respond if you are available.`,
    created_at: now
  }));
  if (alertRows.length) {
    const { error: alertError } = await db.from('notifications').insert(alertRows);
    if (alertError) throw alertError;
    await Promise.all(ranked.map((d, index) => sendAlertsToUser(db, d.id, {
      title: `Blood request: ${bloodGroup}`,
      body: `A patient at ${hospital}, ${city} needs ${bloodGroup} blood. Open BloodHub to respond.`,
      url: '/?view=notifications'
    }, `BloodHub: A patient at ${hospital}, ${city} needs ${bloodGroup} blood. Open BloodHub to respond. Reply in the app if you can help.`, { sendSms: index < smsAlertLimit })));
  }
  const first = ranked[0] ? { name: ranked[0].full_name, blood_group: ranked[0].blood_group, area: ranked[0].area, distance_km: ranked[0].distanceKm } : null;
  return res.status(201).json({ request, matches_count: ranked.length, top_candidate: first });
}));

app.post('/api/notifications/mark-read', requireUser, asyncRoute(async (req, res) => {
  const { error } = await req.app.locals.supabase.from('notifications').update({ status: 'read' })
    .eq('recipient_id', req.user.id).in('type', ['donor_accepted', 'request_closed']).eq('status', 'pending');
  if (error) throw error;
  return res.json({ ok: true });
}));

app.get('/api/notifications', requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const viewerProfile = await getProfile(db, req.user.id);
  const { data: notes, error } = await db.from('notifications')
    .select('id,actor_id,request_id,type,status,title,body,created_at')
    .eq('recipient_id', req.user.id).order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  const requestIds = [...new Set((notes || []).map(n => n.request_id).filter(Boolean))];
  const actorIds = [...new Set((notes || []).filter(n => n.type === 'donor_accepted' || n.status === 'accepted').map(n => n.actor_id).filter(Boolean))];
  let requestsById = {};
  let actorsById = {};
  if (requestIds.length) {
    const { data, error: requestError } = await db.from('blood_requests')
      .select('id,patient_name,blood_group,units,hospital,city,area,contact_phone,latitude,longitude,needed_by,notes,status,created_by')
      .in('id', requestIds);
    if (requestError) throw requestError;
    requestsById = Object.fromEntries((data || []).map(r => [r.id, r]));
  }
  if (actorIds.length) {
    const { data, error: actorError } = await db.from('profiles')
      .select('id,full_name,phone,blood_group,city,area').in('id', actorIds);
    if (actorError) throw actorError;
    actorsById = Object.fromEntries((data || []).map(a => [a.id, a]));
  }
  const enriched = (notes || []).map(n => {
    const r = n.request_id ? requestsById[n.request_id] : null;
    let request = r ? { id: r.id, patient_name: r.patient_name, blood_group: r.blood_group, units: r.units, hospital: r.hospital, city: r.city, area: r.area, needed_by: r.needed_by, notes: r.notes, status: r.status } : null;
    // Donor sees the patient's phone only after accepting the invitation.
    if (r && n.type === 'blood_match') {
      request.distance_km = haversineKm(viewerProfile?.latitude, viewerProfile?.longitude, r.latitude, r.longitude);
      if (n.status === 'accepted') request.contact_phone = r.contact_phone;
    }
    const donor = n.type === 'donor_accepted' && n.actor_id ? actorsById[n.actor_id] || null : null;
    return { ...n, request, donor };
  });
  return res.json({ notifications: enriched });
}));

app.post('/api/notifications/:id/respond', writeLimiter, requireUser, asyncRoute(async (req, res) => {
  const db = req.app.locals.supabase;
  const id = req.params.id;
  const response = req.body.response;
  if (!isUuid(id) || !['accept', 'decline'].includes(response)) return res.status(400).json({ error: 'Invalid donor response.' });
  const { data: notification, error } = await db.from('notifications')
    .select('id,request_id,status').eq('id', id).eq('recipient_id', req.user.id).eq('type', 'blood_match').maybeSingle();
  if (error) throw error;
  if (!notification || notification.status !== 'pending') return res.status(404).json({ error: 'This donor invitation is no longer available.' });
  if (response === 'decline') {
    const { error: updateError } = await db.from('notifications').update({ status: 'declined' }).eq('id', id).eq('recipient_id', req.user.id);
    if (updateError) throw updateError;
    return res.json({ ok: true, status: 'declined' });
  }
  const { data: result, error: rpcError } = await db.rpc('accept_blood_request', {
    p_notification_id: id,
    p_donor_id: req.user.id
  });
  if (rpcError) throw rpcError;
  if (!result?.ok) return res.status(409).json({ error: 'Another donor has already accepted this request, or it has been closed.' });
  const { data: patient } = await db.from('profiles').select('full_name').eq('id', result.patient_id).maybeSingle();
  const { data: request } = await db.from('blood_requests')
    .select('id,hospital,contact_phone,blood_group,city,area').eq('id', result.request_id).maybeSingle();
  await sendAlertsToUser(db, result.patient_id, {
    title: 'A donor has accepted your request',
    body: 'A compatible donor has responded. Open BloodHub to view their contact details.',
    url: '/?view=notifications'
  }, `BloodHub: A compatible donor accepted your request at ${request?.hospital || 'your hospital'}. Log in to view donor contact details.`);
  return res.json({ ok: true, status: 'accepted', patient_name: patient?.full_name || 'Patient', request });
}));

app.post('/api/requests/:id/cancel', writeLimiter, requireUser, asyncRoute(async (req, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Invalid request.' });
  const db = req.app.locals.supabase;
  const { data, error } = await db.from('blood_requests').update({ status: 'cancelled' })
    .eq('id', id).eq('created_by', req.user.id).eq('status', 'open')
    .select('id').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Request not found or it has already been matched.' });
  const { data: pending } = await db.from('notifications').select('recipient_id')
    .eq('request_id', id).eq('type', 'blood_match').eq('status', 'pending');
  await db.from('notifications').update({ status: 'expired', body: 'This blood request has been cancelled.' })
    .eq('request_id', id).eq('type', 'blood_match').eq('status', 'pending');
  await Promise.all((pending || []).map((n, index) => sendAlertsToUser(db, n.recipient_id, {
    title: 'Blood request cancelled', body: 'The patient has cancelled this request.', url: '/?view=notifications'
  }, 'BloodHub: The blood request you were invited to help with has been cancelled.', { sendSms: index < smsAlertLimit })));
  return res.json({ ok: true });
}));

app.post('/api/requests/:id/fulfill', writeLimiter, requireUser, asyncRoute(async (req, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Invalid request.' });
  const db = req.app.locals.supabase;
  const { data, error } = await db.from('blood_requests').update({ status: 'fulfilled' })
    .eq('id', id).eq('created_by', req.user.id).eq('status', 'matched')
    .select('id,matched_donor_id').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json({ error: 'Only the owner can mark a matched request as fulfilled.' });
  if (data.matched_donor_id) {
    await db.from('notifications').insert({
      recipient_id: data.matched_donor_id, actor_id: req.user.id, request_id: id,
      type: 'request_closed', status: 'read', title: 'Request marked fulfilled',
      body: 'The patient has marked this blood request as fulfilled.'
    });
    await sendAlertsToUser(db, data.matched_donor_id, {
      title: 'Request marked fulfilled', body: 'The patient has marked this blood request as fulfilled.', url: '/?view=notifications'
    }, 'BloodHub: The patient has marked the blood request as fulfilled. Thank you for being available.');
  }
  return res.json({ ok: true });
}));

app.post('/api/availability', writeLimiter, requireUser, asyncRoute(async (req, res) => {
  const available = Boolean(req.body.available);
  const db = req.app.locals.supabase;
  const { data, error } = await db.from('profiles').update({ available })
    .eq('id', req.user.id).eq('donor_visible', true).select('available').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(409).json({ error: 'Enable donor visibility in your profile before changing availability.' });
  return res.json({ available: data.available });
}));

app.post('/api/push/subscribe', requireUser, asyncRoute(async (req, res) => {
  if (!pushConfigured) return res.status(503).json({ error: 'Web push has not been configured by the site administrator.' });
  const subscription = req.body.subscription;
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    return res.status(400).json({ error: 'Invalid browser push subscription.' });
  }
  const { error } = await req.app.locals.supabase.from('push_subscriptions').upsert({
    user_id: req.user.id, endpoint: subscription.endpoint, subscription
  }, { onConflict: 'endpoint' });
  if (error) throw error;
  return res.json({ ok: true });
}));

app.delete('/api/push/subscribe', requireUser, asyncRoute(async (req, res) => {
  const endpoint = cleanText(req.body.endpoint, 2048);
  if (!endpoint) return res.status(400).json({ error: 'Missing subscription endpoint.' });
  const { error } = await req.app.locals.supabase.from('push_subscriptions').delete()
    .eq('user_id', req.user.id).eq('endpoint', endpoint);
  if (error) throw error;
  return res.json({ ok: true });
}));

app.get('/api/compatibility/:group', (_req, res) => {
  const group = cleanText(_req.params.group, 4).toUpperCase();
  if (!GROUP_SET.has(group)) return res.status(400).json({ error: 'Unknown blood group.' });
  return res.json({ recipient_group: group, compatible_donor_groups: compatibleDonorGroups(group), note: 'Preliminary red-cell ABO/Rh compatibility only; not a transfusion approval.' });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));

app.use(express.static(distDir, { maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0, etag: true }));
app.get('/{*path}', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distDir, 'index.html'), error => error && next(error));
});

app.use((error, _req, res, _next) => {
  console.error('API error:', error?.message || error);
  const status = Number(error?.status || error?.statusCode || 500);
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: status < 500 ? (error.message || 'Request could not be completed.') : 'The server could not complete this request. Please try again.'
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`BloodHub Chitral listening on port ${PORT}`);
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) console.warn('Supabase credentials are missing. Configure the environment before enabling live sign-in/data.');
  if (!pushConfigured) console.warn('VAPID keys are missing. In-app notifications will work; offline browser push is disabled.');
});
