import { createClient } from '@supabase/supabase-js';
import './styles.css';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;
const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.includes('YOUR_PROJECT'));
const supabase = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { session: null, profile: null, requests: [], myRequests: [], donors: [], notifications: [], view: 'home', voice: localStorage.getItem('bloodhub-voice') === 'on', geo: null, requestGeo: null, channel: null, pushEnabled: false, bootingUserId: null };

const fmtDate = value => value ? new Date(value).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'Time not set';
const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const groupClass = group => `group-${String(group || '').replace('+','plus').replace('-','minus')}`;
const initials = name => String(name || 'BH').split(/\s+/).slice(0,2).map(x => x[0]?.toUpperCase() || '').join('');

async function api(path, options = {}) {
  const token = state.session?.access_token;
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) };
  const response = await fetch(path, { ...options, headers, body: options.body ? JSON.stringify(options.body) : undefined });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}

function toast(message, type = 'info') {
  const el = $('#toast'); el.textContent = message; el.className = `toast show ${type}`;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 4200);
}
function showModal(id) { const modal = document.getElementById(id); if (modal && !modal.open) modal.showModal(); }
function closeModal(id) { const modal = document.getElementById(id); if (modal?.open) modal.close(); }
function fmtKm(km) { return km === null || km === undefined ? 'Distance unavailable' : `≈ ${km.toFixed(1)} km away`; }
function fmtEtaText(km) { return km === null || km === undefined ? 'Location not shared' : 'Straight-line estimate'; }

function normalizePhone(value) {
  let phone = String(value || '').replace(/[\s()-]/g, '');
  if (/^03\d{9}$/.test(phone)) phone = `+92${phone.slice(1)}`;
  else if (/^92\d{10}$/.test(phone)) phone = `+${phone}`;
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('Enter a valid international phone number, for example +923001234567.');
  return phone;
}

function requestCard(r, compact = false) {
  const status = r.status || 'open';
  const statusLabel = status === 'matched' ? 'Donor accepted' : status === 'fulfilled' ? 'Fulfilled' : status === 'cancelled' ? 'Cancelled' : 'Open request';
  return `<article class="request-card ${compact ? 'compact-card' : ''}">
    <div class="request-card-top"><span class="blood-type ${groupClass(r.blood_group)}">${esc(r.blood_group)}</span><span class="status-pill ${status}">${statusLabel}</span></div>
    <h4>${esc(r.hospital)}</h4><div class="request-meta"><span>⌖ ${esc(r.area)}, ${esc(r.city)}</span><span>◷ ${fmtDate(r.needed_by)}</span></div>
    <div class="request-card-bottom"><span>${Number(r.units || 1)} unit${Number(r.units || 1) > 1 ? 's' : ''} needed</span>${r.status === 'matched' ? '<span class="matched-label">✓ Donor found</span>' : `<span class="request-time">${fmtDate(r.created_at)}</span>`}</div>
    ${r.status === 'open' && r.created_by === state.session?.user?.id && r.recommended_donor ? `<div class="accepted-donor recommendation"><b>System's first-ranked donor: ${esc(r.recommended_donor.full_name)}</b><small>${esc(r.recommended_donor.blood_group)} · ${esc(r.recommended_donor.area)} · Notification sent; donor has not accepted yet.</small></div>` : ''}
    ${r.status === 'matched' && r.matched_donor ? `<div class="accepted-donor"><b>Accepted by ${esc(r.matched_donor.full_name)}</b><span>${esc(r.matched_donor.phone || '')}</span><small>${esc(r.matched_donor.blood_group)} · ${esc(r.matched_donor.area)}${r.distance_km !== null && r.distance_km !== undefined ? ` · approx. ${r.distance_km.toFixed(1)} km (straight-line)` : ''}</small></div>` : ''}
    ${!compact && r.status === 'open' && state.profile && r.created_by !== state.session?.user?.id ? '' : ''}
    ${r.status === 'open' && r.created_by === state.session?.user?.id ? `<button class="text-link cancel-request" data-cancel-request="${esc(r.id)}">Cancel request</button>` : ''}
    ${r.status === 'matched' && r.created_by === state.session?.user?.id ? `<button class="text-link" data-fulfill-request="${esc(r.id)}">Mark as fulfilled</button>` : ''}
  </article>`;
}

function donorCard(d, compact = false) {
  return `<article class="donor-card ${compact ? 'compact-card' : ''}"><div class="donor-avatar">${esc(initials(d.full_name))}</div><div class="donor-info"><div class="donor-name-line"><h4>${esc(d.full_name)}</h4><span class="available-dot" title="Available"></span></div><div class="donor-tags"><span class="blood-type ${groupClass(d.blood_group)}">${esc(d.blood_group)}</span><span>⌖ ${esc(d.area)}, ${esc(d.city)}</span></div><small>Phone details shared only after a donor accepts a request.</small></div><span class="available-badge">Available</span></article>`;
}

function notificationCard(n) {
  const r = n.request || {};
  if (n.type === 'blood_match') {
    return `<article class="notification-card ${n.status === 'pending' ? 'unread' : ''}"><div class="notification-symbol red-symbol">♥</div><div class="notification-body"><div class="notification-title-line"><h4>${esc(n.title)}</h4><span class="notification-time">${fmtDate(n.created_at)}</span></div><p>${esc(n.body)}</p>${r.id ? `<div class="notification-detail"><b>${esc(r.blood_group)} blood · ${Number(r.units || 1)} unit(s)</b><span>${esc(r.patient_name || 'Patient')} · ${esc(r.hospital)} · ${esc(r.area)}, ${esc(r.city)}</span><small>Needed by ${fmtDate(r.needed_by)}</small>${r.distance_km !== null && r.distance_km !== undefined ? `<small>Approx. ${r.distance_km.toFixed(1)} km from your saved location (straight-line, not driving distance).</small>` : ''}${r.contact_phone ? `<a href="tel:${esc(r.contact_phone)}" class="contact-link">Call patient: ${esc(r.contact_phone)}</a>` : '<small>Patient contact is shared after you accept this request.</small>'}</div>` : ''}${n.status === 'pending' ? `<div class="notification-actions"><button class="btn btn-primary btn-sm" data-respond="accept" data-id="${esc(n.id)}">I'm available — accept</button><button class="btn btn-light btn-sm" data-respond="decline" data-id="${esc(n.id)}">Decline</button></div>` : `<span class="status-pill ${n.status}">${n.status === 'accepted' ? 'You accepted' : n.status === 'expired' ? 'Closed' : 'Declined'}</span>`}</div></article>`;
  }
  if (n.type === 'donor_accepted') {
    const donor = n.donor || {};
    return `<article class="notification-card ${n.status === 'pending' ? 'unread' : ''}"><div class="notification-symbol green-symbol">✓</div><div class="notification-body"><div class="notification-title-line"><h4>${esc(n.title)}</h4><span class="notification-time">${fmtDate(n.created_at)}</span></div><p>${esc(n.body)}</p>${donor.id ? `<div class="notification-detail"><b>${esc(donor.full_name)} accepted your request</b><span>${esc(donor.blood_group)} · ${esc(donor.area)}, ${esc(donor.city)}</span><a class="contact-link" href="tel:${esc(donor.phone)}">Contact donor: ${esc(donor.phone)}</a></div>` : ''}</div></article>`;
  }
  return `<article class="notification-card"><div class="notification-symbol">ℹ</div><div class="notification-body"><h4>${esc(n.title)}</h4><p>${esc(n.body)}</p><span class="notification-time">${fmtDate(n.created_at)}</span></div></article>`;
}

function emptyState(title, body, action = '') {
  return `<div class="empty-state"><div class="empty-icon">♡</div><h3>${title}</h3><p>${body}</p>${action}</div>`;
}

function renderHome() {
  if (!state.session) {
    $('#homeRequests').innerHTML = emptyState('Sign in to view live requests', 'Live requests are shared with signed-in members in your city.', '<button class="btn btn-outline btn-sm" data-action="login">Log in</button>');
    $('#homeDonors').innerHTML = emptyState('Sign in to view available donors', 'Only opted-in donor profiles are shown to signed-in members.', '<button class="btn btn-outline btn-sm" data-action="login">Log in</button>');
    $('#myRequests').innerHTML = '<div class="empty-inline">Log in to see your requests.</div>';
    return;
  }
  const reqs = state.requests.slice(0, 3);
  const donors = state.donors.slice(0, 3);
  $('#homeRequests').innerHTML = reqs.length ? reqs.map(r => requestCard(r, true)).join('') : emptyState('No open requests right now', 'New patient requests will appear here. You can post one when blood is needed.', '<button class="btn btn-outline btn-sm" data-action="post-request">Post a blood need</button>');
  $('#homeDonors').innerHTML = donors.length ? donors.map(d => donorCard(d, true)).join('') : emptyState('No donors listed yet', 'Available donors who opt in will appear here.', '<button class="btn btn-outline btn-sm" data-action="join-donor">Join as a donor</button>');
  $('#myRequests').innerHTML = state.session ? (state.myRequests.length ? state.myRequests.slice(0,3).map(r => requestCard({ ...r, created_by: state.session?.user?.id }, true)).join('') : '<div class="empty-inline">You have not posted any blood requests.</div>') : '<div class="empty-inline">Log in to see your requests.</div>';
}
function renderRequests() {
  if (!state.session) { $('#allRequests').innerHTML = emptyState('Sign in to view blood requests', 'Open requests are shared with verified members only.', '<button class="btn btn-outline btn-sm" data-action="login">Log in</button>'); return; }
  const group = $('#requestFilter').value;
  const filtered = state.requests.filter(r => group === 'all' || r.blood_group === group);
  $('#allRequests').innerHTML = filtered.length ? filtered.map(r => requestCard(r)).join('') : emptyState('No matching requests', 'There are no open requests for this blood group in your selected city.');
}
function renderDonors() {
  if (!state.session) { $('#allDonors').innerHTML = emptyState('Sign in to view donors', 'Donors must opt into the directory, and only signed-in members can view it.', '<button class="btn btn-outline btn-sm" data-action="login">Log in</button>'); return; }
  const donors = state.donors; // The API applies recipient-compatible matching when a group filter is selected.
  $('#allDonors').innerHTML = donors.length ? donors.map(d => donorCard(d)).join('') : emptyState('No matching available donors', 'Donors appear here only after they verify their phone, opt into the directory and mark themselves available.');
}
function renderNotifications() {
  if (!state.session) { $('#notificationList').innerHTML = emptyState('Sign in to view notifications', 'Donor invitations and patient updates are private to each account.', '<button class="btn btn-outline btn-sm" data-action="login">Log in</button>'); return; }
  $('#notificationList').innerHTML = state.notifications.length ? state.notifications.map(notificationCard).join('') : emptyState("You're all caught up", 'New compatible blood requests and donor responses will appear here.');
  const count = state.notifications.filter(n => n.status === 'pending').length;
  $('#navCount').textContent = count; $('#navCount').hidden = count === 0;
  $('#voiceStatus').textContent = state.voice ? 'On' : 'Off';
  $('#voiceButton').classList.toggle('voice-on', state.voice);
}

function setView(view) {
  state.view = view;
  $$('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== view; });
  $$('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  const titles = {
    home: ['Find help. Give hope.', 'Live blood requests and available donors shared by verified members.'],
    requests: ['Blood needed', 'Review open blood requests in your city. Patient contact details remain private until a donor accepts.'],
    donors: ['Available donors', 'Members who have opted in and currently marked themselves available.'],
    notifications: ['Your notifications', 'Respond to compatible requests and follow donor responses.']
  };
  $('#viewTitle').textContent = titles[view][0]; $('#viewDescription').textContent = titles[view][1];
  $('#sectionHeading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (view === 'notifications') loadNotifications();
}

async function refreshData() {
  if (!state.session) {
    state.profile = null; state.requests = []; state.donors = []; state.myRequests = []; state.notifications = [];
    renderAll(); return;
  }
  try {
    const [dashboard, feed, donors] = await Promise.all([api('/api/dashboard'), api('/api/feed'), api('/api/donors')]);
    state.profile = dashboard.profile; state.myRequests = dashboard.requests || []; state.notifications = dashboard.notifications || [];
    state.requests = feed.requests || []; state.donors = donors.donors || [];
    if (!state.profile) openProfileModal();
    else if (state.view === 'donors') await refreshDonorsForFilter();
    renderAll();
  } catch (error) {
    toast(error.message, 'error');
    if (/complete your profile/i.test(error.message)) openProfileModal();
  }
}
async function loadNotifications() {
  if (!state.session || !state.profile) return;
  try { await api('/api/notifications/mark-read', { method: 'POST', body: {} }); state.notifications = (await api('/api/notifications')).notifications || []; renderNotifications(); }
  catch (error) { toast(error.message, 'error'); }
}
async function refreshDonorsForFilter() {
  if (!state.session) return;
  const group = $('#donorFilter').value;
  const query = group === 'all' ? '' : `?for=${encodeURIComponent(group)}`;
  const result = await api(`/api/donors${query}`); state.donors = result.donors || [];
}
function renderAll() { renderHome(); renderRequests(); renderDonors(); renderNotifications(); updateAuthControls(); }
function updateAuthControls() {
  $('#signinButton').hidden = Boolean(state.session);
  $('#headerJoinButton').hidden = Boolean(state.session);
  $('#accountButton').hidden = !state.session;
  $('#accountButton').textContent = state.profile ? initials(state.profile.full_name) : 'BH';
}

function openProfileModal() {
  const p = state.profile;
  $('#profileName').value = p?.full_name || state.session?.user?.user_metadata?.full_name || '';
  $('#profilePhone').value = state.session?.user?.phone || '';
  $('#profileGroup').value = p?.blood_group || '';
  $('#profileCity').value = p?.city || 'Chitral';
  $('#profileArea').value = p?.area || '';
  $('#lastDonation').value = p?.last_donation_date || '';
  $('#smsConsent').checked = Boolean(p?.sms_alert_consent);
  $('#donorVisible').checked = Boolean(p?.donor_visible);
  $('#availableNow').checked = Boolean(p?.available);
  $('#profileConsent').checked = Boolean(p);
  if (p?.latitude !== null && p?.latitude !== undefined) {
    state.geo = { latitude: p.latitude, longitude: p.longitude };
    $('#profileLocationStatus').textContent = 'Approximate coordinates saved with your consent.';
  } else { state.geo = null; $('#profileLocationStatus').textContent = 'No location shared.'; }
  $('#profileTitle').textContent = p ? 'Update your profile' : 'Complete your profile';
  showModal('profileModal');
}

function setLocation(button, statusEl, target) {
  if (!navigator.geolocation) return toast('Location is not available in this browser.', 'error');
  button.disabled = true; button.textContent = 'Finding location…';
  navigator.geolocation.getCurrentPosition(position => {
    target.latitude = Number(position.coords.latitude.toFixed(3));
    target.longitude = Number(position.coords.longitude.toFixed(3));
    statusEl.textContent = 'Location captured. It will be used only for approximate distance calculations.';
    button.disabled = false; button.textContent = 'Update location';
    toast('Location added. You can remove it by saving without location.', 'success');
  }, error => {
    statusEl.textContent = error.code === 1 ? 'Location permission was not granted.' : 'Could not get your location.';
    button.disabled = false; button.textContent = 'Use my location';
  }, { enableHighAccuracy: false, timeout: 12000, maximumAge: 60000 });
}

async function enablePush() {
  if (!state.session) return showAuth();
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return toast('Web push is not supported by this browser.', 'error');
  try {
    const config = await api('/api/config');
    if (!config.pushEnabled || !config.vapidPublicKey) return toast('The site administrator has not configured web-push keys yet.', 'error');
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return toast('Browser notification permission was not granted.', 'error');
    const registration = await navigator.serviceWorker.register('/sw.js');
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey) });
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: subscription.toJSON() } });
    state.pushEnabled = true; toast('Phone/browser notifications are enabled.', 'success');
  } catch (error) { toast(error.message, 'error'); }
}
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64); return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function speak(text) {
  if (!state.voice || !('speechSynthesis' in window)) return;
  try { window.speechSynthesis.cancel(); const utterance = new SpeechSynthesisUtterance(text); utterance.lang = 'en-US'; utterance.rate = 0.94; window.speechSynthesis.speak(utterance); } catch { /* Voice is an optional browser feature. */ }
}
function toggleVoice() {
  state.voice = !state.voice; localStorage.setItem('bloodhub-voice', state.voice ? 'on' : 'off'); renderNotifications();
  if (state.voice) { speak('Voice alerts are enabled for BloodHub Chitral.'); toast('Voice alerts enabled while BloodHub is open.', 'success'); }
  else { window.speechSynthesis?.cancel(); toast('Voice alerts turned off.'); }
}
function subscribeRealtime() {
  if (!supabase || !state.session?.user?.id) return;
  if (state.channel) supabase.removeChannel(state.channel);
  const userId = state.session.user.id;
  state.channel = supabase.channel(`bloodhub-notifications-${userId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${userId}` }, async payload => {
      const item = payload.new;
      toast(item.title || 'New BloodHub update', 'success');
      speak(`${item.title || 'BloodHub update'}. ${item.body || ''}`);
      await refreshData();
      if (state.view === 'notifications') await loadNotifications();
    })
    .subscribe();
}

async function afterSignIn(session) {
  const userId = session?.user?.id;
  if (!userId) return;
  const sameUser = state.session?.user?.id === userId;
  state.session = session; // Keep refreshed access tokens for subsequent API calls.
  if (state.bootingUserId === userId || (sameUser && state.profile)) { updateAuthControls(); return; }
  state.bootingUserId = userId;
  updateAuthControls();
  try {
    const result = await api('/api/profile'); state.profile = result.profile;
    if (!state.profile) openProfileModal();
    else await refreshData();
  } catch (error) {
    if (error.message.toLowerCase().includes('not found')) openProfileModal();
    else toast(error.message, 'error');
  }
  subscribeRealtime();
  state.bootingUserId = null;
}
function showAuth() {
  $('#phoneStep').hidden = false; $('#otpStep').hidden = true; $('#authPhone').value = '';
  $('#authTitle').textContent = 'Join BloodHub Chitral';
  showModal('authModal');
}

$('#authForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!supabase) return toast('Administrator setup is incomplete. Add the Supabase keys and deploy the database.', 'error');
  try {
    const phone = normalizePhone($('#authPhone').value);
    const { error } = await supabase.auth.signInWithOtp({ phone });
    if (error) throw error;
    state.pendingPhone = phone;
    $('#phoneStep').hidden = true; $('#otpStep').hidden = false;
    $('#authHelp').textContent = `Enter the verification code sent to ${phone}.`;
    $('#authOtp').focus(); toast('Verification code sent by SMS.', 'success');
  } catch (error) { toast(error.message, 'error'); }
});
$('#verifyOtpButton').addEventListener('click', async () => {
  try {
    const token = $('#authOtp').value.trim();
    if (!/^\d{6}$/.test(token)) throw new Error('Enter the 6-digit code from your SMS.');
    const { data, error } = await supabase.auth.verifyOtp({ phone: state.pendingPhone, token, type: 'sms' });
    if (error) throw error;
    closeModal('authModal'); toast('Phone verified. Welcome to BloodHub.', 'success');
    await afterSignIn(data.session);
  } catch (error) { toast(error.message, 'error'); }
});
$('#changePhoneButton').addEventListener('click', () => { $('#phoneStep').hidden = false; $('#otpStep').hidden = true; $('#authOtp').value = ''; });

$('#profileForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.session) return showAuth();
  if (!$('#profileConsent').checked) return toast('Please confirm the profile data consent.', 'error');
  try {
    const body = {
      full_name: $('#profileName').value,
      blood_group: $('#profileGroup').value,
      city: $('#profileCity').value,
      area: $('#profileArea').value,
      donor_visible: $('#donorVisible').checked,
      available: $('#availableNow').checked,
      sms_alert_consent: $('#smsConsent').checked,
      last_donation_date: $('#lastDonation').value || null,
      latitude: state.geo?.latitude ?? null,
      longitude: state.geo?.longitude ?? null
    };
    const result = await api('/api/profile', { method: 'PUT', body });
    state.profile = result.profile; closeModal('profileModal'); toast('Your profile has been saved.', 'success'); await refreshData(); subscribeRealtime();
  } catch (error) { toast(error.message, 'error'); }
});

function openRequestModal() {
  if (!state.session) return showAuth();
  if (!state.profile) return openProfileModal();
  $('#requestPatientName').value = state.profile.full_name || '';
  $('#requestGroup').value = ''; $('#requestHospital').value = ''; $('#requestNotes').value = '';
  $('#requestCity').value = state.profile.city || 'Chitral'; $('#requestArea').value = state.profile.area || '';
  const date = new Date(Date.now() + 3 * 60 * 60 * 1000); date.setMinutes(Math.ceil(date.getMinutes()/15)*15, 0, 0);
  $('#neededBy').value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0,16);
  state.requestGeo = null; $('#requestLocationStatus').textContent = 'No coordinates attached.';
  showModal('requestModal');
}
$('#requestForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const result = await api('/api/requests', { method: 'POST', body: {
      patient_name: $('#requestPatientName').value,
      blood_group: $('#requestGroup').value,
      units: Number($('#requestUnits').value),
      hospital: $('#requestHospital').value,
      city: $('#requestCity').value,
      area: $('#requestArea').value,
      needed_by: new Date($('#neededBy').value).toISOString(),
      notes: $('#requestNotes').value,
      latitude: state.requestGeo?.latitude ?? null,
      longitude: state.requestGeo?.longitude ?? null
    }});
    closeModal('requestModal'); $('#requestForm').reset();
    toast(result.matches_count ? `Request posted. ${result.matches_count} compatible donor alert(s) sent${result.top_candidate ? `. First-ranked donor: ${result.top_candidate.name}` : ''}.` : 'Request posted. No currently available compatible donors were found in this city.', result.matches_count ? 'success' : 'info');
    await refreshData(); setView('home');
  } catch (error) { toast(error.message, 'error'); }
});

$('#requestFilter').addEventListener('change', renderRequests);
$('#donorFilter').addEventListener('change', async () => { try { await refreshDonorsForFilter(); renderDonors(); } catch (e) { toast(e.message,'error'); } });
$('#profileLocationButton').addEventListener('click', event => setLocation(event.currentTarget, $('#profileLocationStatus'), state.geo || (state.geo = {})));
$('#clearProfileLocation').addEventListener('click', () => { state.geo = null; $('#profileLocationStatus').textContent = 'Saved coordinates will be removed when you save this profile.'; });
$('#donorVisible').addEventListener('change', () => { if (!$('#donorVisible').checked) $('#availableNow').checked = false; });
$('#requestLocationButton').addEventListener('click', event => setLocation(event.currentTarget, $('#requestLocationStatus'), state.requestGeo || (state.requestGeo = {})));

async function respondToRequest(id, response) {
  try {
    const result = await api(`/api/notifications/${id}/respond`, { method: 'POST', body: { response } });
    toast(response === 'accept' ? 'You accepted the donor request. The patient has been notified.' : 'You declined this request.', 'success');
    if (response === 'accept' && result.request?.contact_phone) toast(`Patient contact: ${result.request.contact_phone}`, 'success');
    await refreshData(); await loadNotifications();
  } catch (error) { toast(error.message, 'error'); await refreshData(); }
}
async function markFulfilled(id) {
  if (!window.confirm('Has the hospital confirmed that the blood need has been met?')) return;
  try { await api(`/api/requests/${id}/fulfill`, { method: 'POST', body: {} }); toast('Request marked as fulfilled.', 'success'); await refreshData(); }
  catch (error) { toast(error.message, 'error'); }
}
async function cancelRequest(id) {
  if (!window.confirm('Cancel this open blood request? Donor invitations will be closed.')) return;
  try { await api(`/api/requests/${id}/cancel`, { method: 'POST', body: {} }); toast('Request cancelled.', 'success'); await refreshData(); }
  catch (error) { toast(error.message, 'error'); }
}

async function handleAction(action, button) {
  switch (action) {
    case 'login': showAuth(); break;
    case 'post-request': openRequestModal(); break;
    case 'join-donor': if (!state.session) showAuth(); else openProfileModal(); break;
    case 'enable-push': await enablePush(); break;
    case 'voice-toggle': toggleVoice(); break;
    case 'show-safety': showInfo('Safety first', 'BLOOD MATCHING IS NOT MEDICAL CLEARANCE', `<p>BloodHub performs a preliminary red-cell ABO/Rh compatibility screen to identify donor groups that may be suitable. It does not confirm clinical suitability.</p><p>A qualified hospital blood bank must verify the patient's blood group, antibodies, donor eligibility, component type, sample identity and crossmatch. Plasma and platelet compatibility rules are different.</p><p>BloodHub does not supply blood, guarantee a donor, dispatch a donor, or authorize transfusion. In urgent situations, contact the hospital or blood bank directly. Never delay medical care while waiting for an app response.</p>`); break;
    case 'show-privacy': showInfo('Privacy and consent', 'YOUR DETAILS ARE SHARED WITH LIMITS', `<p>Your account uses verified phone sign-in. Your phone number is not displayed in the public donor directory.</p><p>When you post a request, your verified phone is shared with a donor only after that donor accepts. A donor directory listing displays only the name, blood group, city and area when the donor has opted in.</p><p>Location sharing is optional. If enabled, coordinates are used for approximate distance sorting; the public directory does not display exact coordinates.</p><p>Before public launch, the operator must publish a full privacy policy, contact details, data retention period and local-law notices.</p>`); break;
  }
}
function showInfo(title, kicker, html) { $('#infoTitle').textContent = title; $('#infoKicker').textContent = kicker; $('#infoContent').innerHTML = html; showModal('infoModal'); }

document.addEventListener('click', async event => {
  const viewButton = event.target.closest('[data-view]');
  if (viewButton) { event.preventDefault(); setView(viewButton.dataset.view); $('.main-nav').classList.remove('mobile-open'); return; }
  const actionButton = event.target.closest('[data-action]');
  if (actionButton) { await handleAction(actionButton.dataset.action, actionButton); return; }
  const closeButton = event.target.closest('[data-close]');
  if (closeButton) { closeModal(closeButton.dataset.close); return; }
  const respondButton = event.target.closest('[data-respond]');
  if (respondButton) { await respondToRequest(respondButton.dataset.id, respondButton.dataset.respond); return; }
  const cancelButton = event.target.closest('[data-cancel-request]');
  if (cancelButton) { await cancelRequest(cancelButton.dataset.cancelRequest); return; }
  const fulfillButton = event.target.closest('[data-fulfill-request]');
  if (fulfillButton) { await markFulfilled(fulfillButton.dataset.fulfillRequest); return; }
});
$('#signinButton').addEventListener('click', showAuth);
$('#headerJoinButton').addEventListener('click', showAuth);
$('#accountButton').addEventListener('click', () => { $('#accountMenu').hidden = !$('#accountMenu').hidden; });
$('#editProfileButton').addEventListener('click', () => { $('#accountMenu').hidden = true; openProfileModal(); });
$('#signOutButton').addEventListener('click', async () => {
  $('#accountMenu').hidden = true;
  if (supabase) { const { error } = await supabase.auth.signOut(); if (error) toast(error.message, 'error'); else toast('You have been signed out.'); }
});
$('#voiceButton').addEventListener('click', toggleVoice);
$('#menuButton').addEventListener('click', () => { $$('.main-nav').forEach(n => n.classList.toggle('mobile-open')); });
$('#year').textContent = new Date().getFullYear();

async function init() {
  if (!configured) {
    $('#configBanner').hidden = false;
    $('#homeRequests').innerHTML = emptyState('Live database not connected', 'The site owner must add Supabase keys and run the database setup SQL before members can sign in.');
    $('#homeDonors').innerHTML = emptyState('Donor directory is not connected', 'No sample profiles are used. Real member profiles will appear after launch.');
    renderAll(); return;
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const { data } = await supabase.auth.getSession();
  if (data.session) await afterSignIn(data.session);
  else renderAll();
  const initialView = new URLSearchParams(window.location.search).get('view');
  if (['home','requests','donors','notifications'].includes(initialView)) setView(initialView);
  supabase.auth.onAuthStateChange(async (_event, session) => {
    if (session) await afterSignIn(session);
    else {
      if (state.channel) supabase.removeChannel(state.channel);
      state.session = null; state.profile = null; state.channel = null; state.bootingUserId = null; state.geo = null; renderAll();
    }
  });
}

init().catch(error => { console.error(error); toast('BloodHub could not finish loading. Please refresh.', 'error'); });
