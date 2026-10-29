import { test, expect } from 'vitest';
import assert from 'node:assert/strict';
import {
  calculateEAR,
  calculateMAR,
  calculatePERCLOS,
  computeCalibrationBaseline,
  validateSettingsWarnings,
  evaluateCabinAlertState,
  filterSafetyEvents,
  eventsToCSV,
  DEFAULT_SETTINGS,
  type SafetyEventRecord,
} from './cabinguard-logic';

test('calculateEAR computes accurate ratio for open and closed eye contours', () => {
  // Open eye contour: width = 10, vertical heights = 3.2 and 3.0 -> (3.2 + 3.0) / 20 = 0.31
  const openEye = calculateEAR([
    { x: 0, y: 0 },
    { x: 3, y: 1.6 },
    { x: 7, y: 1.5 },
    { x: 10, y: 0 },
    { x: 7, y: -1.5 },
    { x: 3, y: -1.6 },
  ]);
  assert.equal(openEye, 0.31);

  // Closed eye contour: width = 10, vertical heights = 1.2 and 1.2 -> 2.4 / 20 = 0.12
  const closedEye = calculateEAR([
    { x: 0, y: 0 },
    { x: 3, y: 0.6 },
    { x: 7, y: 0.6 },
    { x: 10, y: 0 },
    { x: 7, y: -0.6 },
    { x: 3, y: -0.6 },
  ]);
  assert.equal(closedEye, 0.12);
});

test('calculateMAR computes accurate mouth opening ratio', () => {
  const closedMouth = calculateMAR({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0.9 }, { x: 5, y: -0.9 });
  assert.equal(closedMouth, 0.18);

  const yawningMouth = calculateMAR({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 3.4 }, { x: 5, y: -3.4 });
  assert.equal(yawningMouth, 0.68);
});

test('calculatePERCLOS computes percentage of frames below EAR threshold', () => {
  const samples = [0.31, 0.30, 0.14, 0.12, 0.29, 0.15, 0.32, 0.31, 0.30, 0.28];
  const perclos = calculatePERCLOS(samples, 0.22);
  assert.equal(perclos, 30.0);
});

test('computeCalibrationBaseline filters blink outliers and sets 75% EAR threshold', () => {
  const samples = Array.from({ length: 150 }, (_, i) => (i < 15 ? 0.12 : 0.32));
  const result = computeCalibrationBaseline(samples);
  assert.equal(result.earBaseline, 0.32);
  assert.equal(result.earThreshold, 0.24);
});

test('validateSettingsWarnings flags extreme EAR thresholds', () => {
  const normalWarnings = validateSettingsWarnings(DEFAULT_SETTINGS);
  assert.equal(normalWarnings.length, 0);

  const highEarWarnings = validateSettingsWarnings({
    ...DEFAULT_SETTINGS,
    earThreshold: 0.31,
  });
  assert.equal(highEarWarnings.length, 1);
  assert.ok(highEarWarnings[0].includes('EAR > 0.30'));
});

test('evaluateCabinAlertState transitions correctly between SAFE, WARN, and DANGER', () => {
  const baseTelemetry = {
    ear: 0.31,
    perclos: 4.2,
    mar: 0.18,
    yaw: -3.2,
    pitch: 1.8,
    eyeClosedDuration: 0,
    yawnDuration: 0,
    distractedDuration: 0,
    phoneDetected: false,
    faceDetected: true,
    passengerSeatbeltOk: true,
  };

  assert.equal(evaluateCabinAlertState(baseTelemetry, DEFAULT_SETTINGS).severity, 'SAFE');

  // Microsleep / high PERCLOS -> DANGER
  const drowsy = evaluateCabinAlertState(
    { ...baseTelemetry, ear: 0.13, perclos: 22.4, eyeClosedDuration: 1.8 },
    DEFAULT_SETTINGS
  );
  assert.equal(drowsy.severity, 'DANGER');
  assert.equal(drowsy.code, 'DROWSY');

  // Yawning -> WARN
  const yawning = evaluateCabinAlertState(
    { ...baseTelemetry, mar: 0.68, yawnDuration: 1.5 },
    DEFAULT_SETTINGS
  );
  assert.equal(yawning.severity, 'WARN');
  assert.equal(yawning.code, 'YAWN');
});

test('filterSafetyEvents and eventsToCSV filter and format records accurately', () => {
  const sampleEvents: SafetyEventRecord[] = [
    {
      id: 'EVT-2026-0892',
      timestamp: '22:14:08',
      dateStr: '25/10/2026',
      behavior: 'Vi giấc ngủ',
      severity: 'DANGER',
      source: 'Webcam Live',
      backend: 'TensorRT FP16',
      ear: 0.11,
      mar: 0.19,
      perclos: 24.5,
      yaw: -4.0,
      pitch: -19.4,
      roll: 1.2,
      durationSec: 2.4,
      occupantCount: 2,
      seatbeltStatus: 'Đã thắt (2/2)',
      metricsSummary: 'EAR: 0.11 | PERCLOS: 24.5%',
      scenarioType: 'drowsy',
    },
    {
      id: 'EVT-2026-0891',
      timestamp: '22:09:42',
      dateStr: '25/10/2026',
      behavior: 'Ngáp',
      severity: 'WARN',
      source: 'Video Upload',
      backend: 'ONNX Runtime',
      ear: 0.27,
      mar: 0.68,
      perclos: 8.2,
      yaw: 2.1,
      pitch: -3.0,
      roll: 0.5,
      durationSec: 1.8,
      occupantCount: 1,
      seatbeltStatus: 'Đã thắt (1/1)',
      metricsSummary: 'MAR: 0.68 | Lần 3/5p',
      scenarioType: 'yawning',
    },
  ];

  const dangerOnly = filterSafetyEvents(sampleEvents, { severity: 'DANGER' });
  assert.equal(dangerOnly.length, 1);
  assert.equal(dangerOnly[0].id, 'EVT-2026-0892');

  const csv = eventsToCSV(dangerOnly);
  assert.ok(csv.includes('EVT-2026-0892'));
  assert.ok(csv.includes('Nguy hiểm'));
});
