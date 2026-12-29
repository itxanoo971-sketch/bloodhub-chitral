import test from 'node:test';
import assert from 'node:assert/strict';
import { compatibleDonorGroups, haversineKm, rankDonors } from '../server/matching.js';

test('AB+ recipient can receive red cells from all listed donor groups', () => {
  assert.deepEqual(compatibleDonorGroups('AB+'), ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+']);
});

test('O- recipient accepts only O- red-cell donors', () => {
  assert.deepEqual(compatibleDonorGroups('O-'), ['O-']);
});

test('distance calculation returns approximately 111 km per latitude degree', () => {
  const km = haversineKm(0, 0, 1, 0);
  assert.ok(km > 110 && km < 112);
});

test('ranking prefers exact blood group, then same area, then distance', () => {
  const donors = [
    { id: 'd1', full_name: 'Far B+', blood_group: 'B+', area: 'Booni', latitude: 36.0, longitude: 72.0, available: true },
    { id: 'd2', full_name: 'Nearby O-', blood_group: 'O-', area: 'Chitral', latitude: 35.85, longitude: 71.78, available: true },
    { id: 'd3', full_name: 'Same B+', blood_group: 'B+', area: 'Chitral', latitude: 35.9, longitude: 71.8, available: true },
    { id: 'd4', full_name: 'Unavailable B+', blood_group: 'B+', area: 'Chitral', available: false }
  ];
  const ranked = rankDonors(donors, 'B+', { area: 'Chitral', latitude: 35.9, longitude: 71.8 });
  assert.deepEqual(ranked.map(d => d.id), ['d3', 'd1', 'd2']);
});

test('full recipient compatibility matrix is correct for the eight common groups', () => {
  const expected = {
    'O-': ['O-'],
    'O+': ['O-', 'O+'],
    'A-': ['O-', 'A-'],
    'A+': ['O-', 'O+', 'A-', 'A+'],
    'B-': ['O-', 'B-'],
    'B+': ['O-', 'O+', 'B-', 'B+'],
    'AB-': ['O-', 'A-', 'B-', 'AB-'],
    'AB+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+']
  };
  for (const [recipient, donors] of Object.entries(expected)) {
    assert.deepEqual(compatibleDonorGroups(recipient), donors, `recipient ${recipient}`);
  }
});
