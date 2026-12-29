export const BLOOD_GROUPS = ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'];

// Preliminary red-cell ABO/Rh donor -> recipient compatibility only.
// A hospital blood bank must verify the sample, antibodies, component and crossmatch.
const DONORS_BY_RECIPIENT = {
  'O-': ['O-'],
  'O+': ['O-', 'O+'],
  'A-': ['O-', 'A-'],
  'A+': ['O-', 'O+', 'A-', 'A+'],
  'B-': ['O-', 'B-'],
  'B+': ['O-', 'O+', 'B-', 'B+'],
  'AB-': ['O-', 'A-', 'B-', 'AB-'],
  'AB+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+']
};

export function compatibleDonorGroups(recipientGroup) {
  return DONORS_BY_RECIPIENT[recipientGroup] || [];
}

export function haversineKm(aLat, aLng, bLat, bLng) {
  if ([aLat, aLng, bLat, bLng].some(v => v === null || v === undefined || !Number.isFinite(Number(v)))) return null;
  const toRad = n => Number(n) * Math.PI / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function rankDonors(donors, recipientGroup, request) {
  const accepted = new Set(compatibleDonorGroups(recipientGroup));
  return donors
    .filter(d => d.available && accepted.has(d.blood_group))
    .map(d => {
      const distanceKm = haversineKm(request.latitude, request.longitude, d.latitude, d.longitude);
      const sameArea = Boolean(request.area && d.area && request.area.trim().toLowerCase() === d.area.trim().toLowerCase());
      return { ...d, distanceKm, sameArea, exactGroup: d.blood_group === recipientGroup };
    })
    .sort((a, b) => {
      if (a.exactGroup !== b.exactGroup) return a.exactGroup ? -1 : 1;
      if (a.sameArea !== b.sameArea) return a.sameArea ? -1 : 1;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      if (a.distanceKm !== null) return -1;
      if (b.distanceKm !== null) return 1;
      return a.full_name.localeCompare(b.full_name);
    });
}
