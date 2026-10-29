// DEMO mode turns on simulated content: sample events, scenario simulator, browser-side mock telemetry
// when the AI server is offline, and the Benchmark / Video-test / Calibration demo pages.
// Off by default: in real monitoring, nothing on screen may be simulated.
export const DEMO_MODE = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';
