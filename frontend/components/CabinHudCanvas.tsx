'use client';

import React, { useEffect, useRef } from 'react';
import type {
  SimulationScenario,
  AlertSeverity,
  LivePersonKeypoints,
} from '@/lib/cabinguard-logic';

export interface CabinHudCanvasProps {
  scenario: SimulationScenario;
  severity: AlertSeverity;
  ear: number;
  mar: number;
  perclos: number;
  yaw: number;
  pitch: number;
  roll: number;
  fps: number;
  detMs: number;
  kptMs: number;
  stgcnMs: number;
  show50FaceLandmarks?: boolean;
  show17OmsKeypoints?: boolean;
  show3DHeadAxes?: boolean;
  showOvalGuide?: boolean;
  ovalOutOfBounds?: boolean;
  cameraLabel?: string;
  videoElement?: HTMLVideoElement | null;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  frameImage?: HTMLImageElement | null; // Latest JPEG frame streamed from Python backend
  frameImageRef?: React.RefObject<HTMLImageElement | null>;
  compactMode?: boolean;

  // Real AI Live Stream Overlays (fed from WebSocket)
  realLandmarks50?: Array<[number, number, number]>; // 50 facial landmarks: [x, y, conf]
  realDriverBbox?: [number, number, number, number]; // [x1, y1, x2, y2]
  realPersons17Kpts?: LivePersonKeypoints[]; // OMS skeleton tracks
  realPhonesBbox?: Array<[number, number, number, number]>; // Detected phone boxes
  mirrorMode?: boolean; // Flip horizontal for natural selfie view
}

// COCO 17 Keypoint Skeleton Connection Pairs
const COCO_BONES: [number, number][] = [
  [0, 1], [0, 2], [1, 3], [2, 4], // Head/Ears
  [5, 6], // Shoulders
  [5, 7], [7, 9], // Left arm
  [6, 8], [8, 10], // Right arm
  [5, 11], [6, 12], // Torso
  [11, 12], // Hips
  [11, 13], [13, 15], // Left leg
  [12, 14], [14, 16], // Right leg
];

export default function CabinHudCanvas({
  scenario,
  severity,
  ear,
  mar,
  perclos,
  yaw,
  pitch,
  roll,
  fps,
  detMs,
  kptMs,
  stgcnMs,
  show50FaceLandmarks = true,
  show17OmsKeypoints = true,
  show3DHeadAxes = true,
  showOvalGuide = false,
  ovalOutOfBounds = false,
  cameraLabel = 'CAM_01 | 1280x720 | IR Mode',
  videoElement = null,
  videoRef,
  frameImage = null,
  frameImageRef,
  compactMode = false,
  realLandmarks50,
  realDriverBbox,
  realPersons17Kpts,
  realPhonesBbox,
  mirrorMode = false,
}: CabinHudCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef({
    scenario,
    severity,
    ear,
    mar,
    perclos,
    yaw,
    pitch,
    roll,
    fps,
    detMs,
    kptMs,
    stgcnMs,
    show50FaceLandmarks,
    show17OmsKeypoints,
    show3DHeadAxes,
    showOvalGuide,
    ovalOutOfBounds,
    cameraLabel,
    videoElement,
    videoRef,
    frameImage,
    frameImageRef,
    compactMode,
    realLandmarks50,
    realDriverBbox,
    realPersons17Kpts,
    realPhonesBbox,
    mirrorMode,
  });

  useEffect(() => {
    propsRef.current = {
      scenario,
      severity,
      ear,
      mar,
      perclos,
      yaw,
      pitch,
      roll,
      fps,
      detMs,
      kptMs,
      stgcnMs,
      show50FaceLandmarks,
      show17OmsKeypoints,
      show3DHeadAxes,
      showOvalGuide,
      ovalOutOfBounds,
      cameraLabel,
      videoElement,
      videoRef,
      frameImage,
      frameImageRef,
      compactMode,
      realLandmarks50,
      realDriverBbox,
      realPersons17Kpts,
      realPhonesBbox,
      mirrorMode,
    };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let tick = 0;

    const renderFrame = () => {
      tick += 1;
      const p = propsRef.current;
      const w = canvas.width;
      const h = canvas.height;

      // 1. Background Cabin Interior or Live Webcam Frame
      const videoEl = p.videoRef?.current || p.videoElement;
      const frameImg = p.frameImageRef?.current || p.frameImage;
      const frameSource: CanvasImageSource | null =
        frameImg && frameImg.complete && frameImg.naturalWidth > 0
          ? frameImg
          : videoEl && videoEl.readyState >= 2
          ? videoEl
          : null;
      if (frameSource) {
        ctx.save();
        if (p.mirrorMode) {
          ctx.translate(w, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(frameSource, 0, 0, w, h);
        ctx.restore();

        // Subtle dark IR vignette overlay for HUD legibility
        ctx.fillStyle = 'rgba(11, 15, 25, 0.28)';
        ctx.fillRect(0, 0, w, h);
      } else {
        // Simulated Automotive IR Cabin Feed
        const grad = ctx.createRadialGradient(w * 0.5, h * 0.45, 40, w * 0.5, h * 0.5, w * 0.75);
        grad.addColorStop(0, '#162032');
        grad.addColorStop(0.6, '#0F172A');
        grad.addColorStop(1, '#070A12');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        // Subtle scanline grid
        ctx.strokeStyle = 'rgba(31, 41, 55, 0.35)';
        ctx.lineWidth = 1;
        for (let y = 0; y < h; y += 24) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(w, y);
          ctx.stroke();
        }

        // Draw stylized car cabin silhouettes
        ctx.strokeStyle = '#1E293B';
        ctx.lineWidth = 2;
        // Rearview mirror top center
        ctx.fillStyle = '#0B0F19';
        ctx.fillRect(w * 0.43, 14, w * 0.14, 24);
        ctx.strokeRect(w * 0.43, 14, w * 0.14, 24);

        // Driver & Passenger Headrests
        ctx.fillStyle = '#111827';
        ctx.beginPath();
        ctx.roundRect(w * 0.60, h * 0.22, w * 0.14, h * 0.20, 12);
        ctx.roundRect(w * 0.22, h * 0.25, w * 0.13, h * 0.18, 12);
        ctx.fill();
        ctx.stroke();

        // Driver Torso silhouette
        ctx.fillStyle = '#151E30';
        ctx.beginPath();
        ctx.ellipse(w * 0.67, h * 0.74, w * 0.14, h * 0.26, 0, Math.PI, 0);
        ctx.fill();

        // Passenger Torso silhouette
        ctx.beginPath();
        ctx.ellipse(w * 0.285, h * 0.76, w * 0.12, h * 0.24, 0, Math.PI, 0);
        ctx.fill();

        // Seatbelts
        ctx.strokeStyle = '#10B981';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(w * 0.78, h * 0.48);
        ctx.lineTo(w * 0.57, h * 0.88);
        ctx.stroke();

        if (p.scenario !== 'unbelted') {
          ctx.strokeStyle = '#10B981';
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(w * 0.18, h * 0.50);
          ctx.lineTo(w * 0.36, h * 0.88);
          ctx.stroke();
        }
      }

      // ==========================================
      // REAL AI OVERLAY (LIVE INFERENCE FROM GPU)
      // ==========================================
      const scalePt = (pt: [number, number, number]) => {
        let px = pt[0];
        let py = pt[1];
        // Detect normalized [0..1] vs absolute resolution
        if (px <= 1.5 && py <= 1.5) {
          px = px * w;
          py = py * h;
        } else {
          px = (px / 1280) * w;
          py = (py / 720) * h;
        }
        if (p.mirrorMode) {
          px = w - px;
        }
        return { x: px, y: py, conf: pt[2] ?? 1.0 };
      };

      const hasRealDms = Boolean(p.realLandmarks50 && p.realLandmarks50.length >= 50);
      const hasRealOms = Boolean(p.realPersons17Kpts && p.realPersons17Kpts.length > 0);
      const hasRealPhones = Boolean(p.realPhonesBbox && p.realPhonesBbox.length > 0);
      const hasRealAiData = hasRealDms || hasRealOms || hasRealPhones || Boolean(p.realDriverBbox);
      // A real camera image without AI results (e.g. during a camera fault) is NOT a simulation
      const hudSourceTag = hasRealAiData ? '[AI Live]' : frameSource ? '[Chờ AI]' : '[Sim]';

      if (hasRealAiData) {
        const isAlert = p.ear < 0.22 || p.severity === 'DANGER';
        const isMouthAlert = p.mar > 0.55 || p.scenario === 'yawning';
        const landmarkColor = isAlert || isMouthAlert ? '#EF4444' : '#10B981';

        // 1. Draw Real 50 Facial Landmarks (if face detected)
        if (hasRealDms && p.realLandmarks50 && p.show50FaceLandmarks) {
          const pts50 = p.realLandmarks50.map(scalePt);

          // Draw individual points
          pts50.forEach((pt, idx) => {
            if (pt.conf >= 0.25) {
              ctx.beginPath();
              const isEyePt = idx >= 14 && idx <= 29;
              ctx.arc(pt.x, pt.y, isEyePt ? 2.5 : 1.6, 0, Math.PI * 2);
              ctx.fillStyle = landmarkColor;
              ctx.fill();
            }
          });

          // Draw Left Eye contour (14..21)
          if (pts50[14] && pts50[21]) {
            ctx.strokeStyle = isAlert ? '#EF4444' : '#10B981';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(pts50[14].x, pts50[14].y);
            for (let i = 15; i <= 21; i++) {
              ctx.lineTo(pts50[i].x, pts50[i].y);
            }
            ctx.closePath();
            ctx.stroke();
          }

          // Draw Right Eye contour (22..29)
          if (pts50[22] && pts50[29]) {
            ctx.strokeStyle = isAlert ? '#EF4444' : '#10B981';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(pts50[22].x, pts50[22].y);
            for (let i = 23; i <= 29; i++) {
              ctx.lineTo(pts50[i].x, pts50[i].y);
            }
            ctx.closePath();
            ctx.stroke();
          }

          // Draw Inner Lips contour (42..49)
          if (pts50[42] && pts50[49]) {
            ctx.strokeStyle = isMouthAlert ? '#EF4444' : '#10B981';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(pts50[42].x, pts50[42].y);
            for (let i = 43; i <= 49; i++) {
              ctx.lineTo(pts50[i].x, pts50[i].y);
            }
            ctx.closePath();
            ctx.stroke();
          }

          // 2. Draw 3D Head Pose Axes at Nose Tip (Index 13)
          if (p.show3DHeadAxes && pts50[13]) {
            const nose = pts50[13];
            const yawDir = p.mirrorMode ? -1 : 1;
            const yawLength = 36 * yawDir;
            const pitchLength = 36;

            // Yaw Axis (Red)
            ctx.strokeStyle = '#EF4444';
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.moveTo(nose.x, nose.y);
            ctx.lineTo(nose.x + yawLength * Math.cos((p.yaw * Math.PI) / 180), nose.y);
            ctx.stroke();

            // Pitch Axis (Green)
            ctx.strokeStyle = '#10B981';
            ctx.beginPath();
            ctx.moveTo(nose.x, nose.y);
            ctx.lineTo(nose.x, nose.y - pitchLength * Math.cos((p.pitch * Math.PI) / 180));
            ctx.stroke();

            // Roll Axis (Cyan)
            ctx.strokeStyle = '#06B6D4';
            ctx.beginPath();
            ctx.moveTo(nose.x, nose.y);
            ctx.lineTo(nose.x - 20 * yawDir, nose.y + 18);
            ctx.stroke();

            // Nose apex point
            ctx.beginPath();
            ctx.arc(nose.x, nose.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = '#F9FAFB';
            ctx.fill();
          }
        } else if (frameSource && !hasRealDms) {
          // Live camera is active but face is not detected yet
          const cx = w * 0.5;
          const cy = h * 0.44;
          const rx = w * 0.16;
          const ry = h * 0.28;

          ctx.save();
          ctx.strokeStyle = '#06B6D4';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([8, 6]);
          ctx.beginPath();
          ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // 3. Draw Real Driver Bounding Box
        if (p.realDriverBbox) {
          let [bx1, by1, bx2, by2] = p.realDriverBbox;
          if (bx1 <= 1.5) {
            bx1 *= w;
            bx2 *= w;
            by1 *= h;
            by2 *= h;
          } else {
            bx1 = (bx1 / 1280) * w;
            bx2 = (bx2 / 1280) * w;
            by1 = (by1 / 720) * h;
            by2 = (by2 / 720) * h;
          }
          if (p.mirrorMode) {
            const origX1 = bx1;
            bx1 = w - bx2;
            bx2 = w - origX1;
          }

          ctx.strokeStyle = isAlert ? '#EF4444' : '#10B981';
          ctx.lineWidth = 2;
          ctx.strokeRect(bx1, by1, bx2 - bx1, by2 - by1);

          ctx.fillStyle = isAlert ? '#EF4444' : '#10B981';
          ctx.fillRect(bx1, by1 - 22, 190, 22);
          ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = '#0B0F19';
          ctx.fillText(
            isAlert ? '[Tài xế - NGUY HIỂM!]' : '[Tài xế - Bình thường]',
            bx1 + 6,
            by1 - 7
          );
        }

        // 4. Draw Real OMS Persons Skeletons (17 COCO Keypoints) & Seatbelt Visualization
        if (p.show17OmsKeypoints && p.realPersons17Kpts && p.realPersons17Kpts.length > 0) {
          p.realPersons17Kpts.forEach((person) => {
            const personKpts = person.keypoints.map(scalePt);

            // Draw skeleton lines
            ctx.save();
            ctx.strokeStyle = person.role === 'driver' ? '#10B981' : '#06B6D4';
            ctx.lineWidth = 1.8;
            COCO_BONES.forEach(([i, j]) => {
              const ptA = personKpts[i];
              const ptB = personKpts[j];
              if (ptA && ptB && ptA.conf >= 0.25 && ptB.conf >= 0.25) {
                ctx.beginPath();
                ctx.moveTo(ptA.x, ptA.y);
                ctx.lineTo(ptB.x, ptB.y);
                ctx.stroke();
              }
            });
            ctx.restore();

            // Draw 3-point Seatbelt Diagonal Strap
            const isDriver = person.role === 'driver';
            const sIdx = isDriver ? 5 : 6;
            const hIdx = isDriver ? 12 : 11;
            const shoulderPt = personKpts[sIdx];
            const hipPt = personKpts[hIdx];

            if (shoulderPt && hipPt && shoulderPt.conf >= 0.25 && hipPt.conf >= 0.20) {
              ctx.save();
              if (person.seatbeltOk === true) {
                // Belt Fastened: Solid cyan-green glow line
                ctx.strokeStyle = 'rgba(16, 185, 129, 0.85)';
                ctx.lineWidth = 3.5;
                ctx.beginPath();
                ctx.moveTo(shoulderPt.x, shoulderPt.y);
                ctx.lineTo(hipPt.x, hipPt.y);
                ctx.stroke();
              } else if (person.seatbeltOk === false) {
                // Unbelted: Dashed warning amber/red strap
                ctx.setLineDash([6, 4]);
                ctx.strokeStyle = '#EF4444';
                ctx.lineWidth = 2.5;
                ctx.beginPath();
                ctx.moveTo(shoulderPt.x, shoulderPt.y);
                ctx.lineTo(hipPt.x, hipPt.y);
                ctx.stroke();

                // Unbelted text tag along diagonal midpoint
                const midX = (shoulderPt.x + hipPt.x) / 2;
                const midY = (shoulderPt.y + hipPt.y) / 2;
                ctx.fillStyle = '#EF4444';
                ctx.fillRect(midX - 35, midY - 10, 70, 18);
                ctx.fillStyle = '#FFFFFF';
                ctx.font = '700 9px "JetBrains Mono", monospace';
                ctx.textAlign = 'center';
                ctx.fillText('NO SEATBELT', midX, midY + 3);
                ctx.textAlign = 'start';
              }
              ctx.restore();
            }

            // Draw joints
            personKpts.forEach((kpt) => {
              if (kpt.conf >= 0.25) {
                ctx.beginPath();
                ctx.arc(kpt.x, kpt.y, 3, 0, Math.PI * 2);
                ctx.fillStyle = '#06B6D4';
                ctx.fill();
              }
            });
          });
        }

        // 5. Draw Real Phone Bounding Boxes
        if (p.realPhonesBbox && p.realPhonesBbox.length > 0) {
          p.realPhonesBbox.forEach(([px1, py1, px2, py2]) => {
            let x1 = px1 <= 1.5 ? px1 * w : (px1 / 1280) * w;
            let y1 = py1 <= 1.5 ? py1 * h : (py1 / 720) * h;
            let x2 = px2 <= 1.5 ? px2 * w : (px2 / 1280) * w;
            let y2 = py2 <= 1.5 ? py2 * h : (py2 / 720) * h;
            if (p.mirrorMode) {
              const origX1 = x1;
              x1 = w - x2;
              x2 = w - origX1;
            }

            ctx.strokeStyle = '#EF4444';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
            ctx.fillStyle = '#EF4444';
            ctx.fillRect(x1, y1 - 20, 110, 20);
            ctx.fillStyle = '#F9FAFB';
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.fillText('CELL PHONE', x1 + 6, y1 - 6);
          });
        }
      } else if (frameSource && !hasRealAiData) {
        // Live camera is active - AI is acquiring landmarks or face is searching
        const cx = w * 0.5;
        const cy = h * 0.44;
        const rx = w * 0.16;
        const ry = h * 0.28;

        // Animated dashed oval
        ctx.save();
        ctx.strokeStyle = '#06B6D4';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([8, 6]);
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // 4 corner reticle brackets
        ctx.strokeStyle = '#06B6D4';
        ctx.lineWidth = 2.5;
        const cornerSize = 18;
        ctx.beginPath();
        ctx.moveTo(cx - rx - 10, cy - ry + cornerSize);
        ctx.lineTo(cx - rx - 10, cy - ry - 10);
        ctx.lineTo(cx - rx + cornerSize, cy - ry - 10);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx + rx + 10 - cornerSize, cy - ry - 10);
        ctx.lineTo(cx + rx + 10, cy - ry - 10);
        ctx.lineTo(cx + rx + 10, cy - ry + cornerSize);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx - rx - 10, cy + ry - cornerSize);
        ctx.lineTo(cx - rx - 10, cy + ry + 10);
        ctx.lineTo(cx - rx + cornerSize, cy + ry + 10);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx + rx + 10 - cornerSize, cy + ry + 10);
        ctx.lineTo(cx + rx + 10, cy + ry + 10);
        ctx.lineTo(cx + rx + 10, cy + ry - cornerSize);
        ctx.stroke();

        // Pill badge
        ctx.fillStyle = 'rgba(11, 15, 25, 0.85)';
        const pillW = 340;
        ctx.fillRect(cx - pillW / 2, cy + ry + 18, pillW, 26);
        ctx.strokeStyle = '#06B6D4';
        ctx.lineWidth = 1;
        ctx.strokeRect(cx - pillW / 2, cy + ry + 18, pillW, 26);
        ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = '#06B6D4';
        ctx.textAlign = 'center';
        ctx.fillText('ĐANG QUÉT 50 LANDMARKS · VUI LÒNG NHÌN VÀO CAMERA', cx, cy + ry + 35);
        ctx.textAlign = 'start';
      } else if (!frameSource) {
        // ==========================================
        // SYNTHETIC SIMULATION (FALLBACK / MOCK PRESET)
        // Only when there is no real camera image underneath.
        // ==========================================
        const breath = Math.sin(tick * 0.06) * 2;
        const yawOffset = (p.yaw / 45) * 28;
        const pitchOffset = (p.pitch / 30) * -18;
        const driverCenterX =
          (p.showOvalGuide ? w * 0.5 : w * 0.67) +
          (p.ovalOutOfBounds ? -65 : yawOffset * 0.5);
        const driverCenterY =
          (p.showOvalGuide ? h * 0.46 : h * 0.40) + pitchOffset * 0.5 + breath * 0.4;

        // OMS Synthetic Skeleton
        if (p.show17OmsKeypoints && !p.showOvalGuide) {
          const pBoxX = w * 0.16;
          const pBoxY = h * 0.23;
          const pBoxW = w * 0.25;
          const pBoxH = h * 0.68;

          ctx.strokeStyle = p.scenario === 'unbelted' ? '#F59E0B' : '#06B6D4';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(pBoxX, pBoxY, pBoxW, pBoxH);

          ctx.fillStyle = p.scenario === 'unbelted' ? '#F59E0B' : '#111827';
          ctx.fillRect(pBoxX, pBoxY - 22, 224, 22);
          ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = p.scenario === 'unbelted' ? '#0B0F19' : '#F9FAFB';
          ctx.fillText(
            p.scenario === 'unbelted'
              ? '[ID #2: Ghế phụ - CHƯA CÀI ĐAI!]'
              : '[ID #2: Hành khách - Đai OK]',
            pBoxX + 6,
            pBoxY - 7
          );

          // Passenger skeleton
          const pNose = { x: w * 0.285, y: h * 0.36 + breath * 0.3 };
          ctx.fillStyle = '#1E293B';
          ctx.strokeStyle = '#475569';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.ellipse(pNose.x, pNose.y, 34, 44, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          const pLeftShoulder = { x: w * 0.34, y: h * 0.54 };
          const pRightShoulder = { x: w * 0.23, y: h * 0.54 };
          const pLeftElbow = { x: w * 0.36, y: h * 0.70 };
          const pRightElbow = { x: w * 0.21, y: h * 0.70 };
          const pLeftWrist = { x: w * 0.33, y: h * 0.82 };
          const pRightWrist = { x: w * 0.24, y: h * 0.82 };

          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = '#06B6D4';
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(pLeftShoulder.x, pLeftShoulder.y);
          ctx.lineTo(pRightShoulder.x, pRightShoulder.y);
          ctx.lineTo(pRightElbow.x, pRightElbow.y);
          ctx.lineTo(pRightWrist.x, pRightWrist.y);
          ctx.moveTo(pLeftShoulder.x, pLeftShoulder.y);
          ctx.lineTo(pLeftElbow.x, pLeftElbow.y);
          ctx.lineTo(pLeftWrist.x, pLeftWrist.y);
          ctx.stroke();
          ctx.restore();

          [pNose, pLeftShoulder, pRightShoulder, pLeftElbow, pRightElbow].forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = '#06B6D4';
            ctx.fill();
          });

          [pLeftWrist, pRightWrist].forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 2;
            ctx.stroke();
          });

          // Driver Bounding Box
          const dBoxX = w * 0.51;
          const dBoxY = h * 0.18;
          const dBoxW = w * 0.33;
          const dBoxH = h * 0.74;
          ctx.strokeStyle = p.severity === 'DANGER' ? '#EF4444' : '#10B981';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(dBoxX, dBoxY, dBoxW, dBoxH);

          ctx.fillStyle = p.severity === 'DANGER' ? '#EF4444' : '#10B981';
          ctx.fillRect(dBoxX, dBoxY - 22, 200, 22);
          ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
          ctx.fillStyle = '#0B0F19';
          ctx.fillText('[ID #1: Tài xế - Đã cài dây]', dBoxX + 6, dBoxY - 7);

          const dLeftShoulder = { x: w * 0.75, y: h * 0.54 };
          const dRightShoulder = { x: w * 0.59, y: h * 0.54 };
          const dLeftElbow = { x: w * 0.78, y: h * 0.71 };
          const dRightElbow = { x: w * 0.56, y: h * 0.71 };
          const dLeftWrist =
            p.scenario === 'phone'
              ? { x: driverCenterX + 42, y: driverCenterY + 28 }
              : { x: w * 0.72, y: h * 0.76 };
          const dRightWrist = { x: w * 0.62, y: h * 0.76 };

          ctx.save();
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = '#06B6D4';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(dLeftShoulder.x, dLeftShoulder.y);
          ctx.lineTo(dRightShoulder.x, dRightShoulder.y);
          ctx.lineTo(dRightElbow.x, dRightElbow.y);
          ctx.lineTo(dRightWrist.x, dRightWrist.y);
          ctx.moveTo(dLeftShoulder.x, dLeftShoulder.y);
          ctx.lineTo(dLeftElbow.x, dLeftElbow.y);
          ctx.lineTo(dLeftWrist.x, dLeftWrist.y);
          ctx.stroke();
          ctx.restore();

          [dLeftShoulder, dRightShoulder, dLeftElbow, dRightElbow, dLeftWrist].forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
            ctx.fillStyle = '#06B6D4';
            ctx.fill();
          });

          // Steering wheel rim
          ctx.beginPath();
          ctx.arc(w * 0.67, h * 0.83, w * 0.085, 0, Math.PI * 2);
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 6;
          ctx.stroke();

          // Phone box if phone scenario
          if (p.scenario === 'phone') {
            const phX = driverCenterX + 26;
            const phY = driverCenterY + 4;
            ctx.fillStyle = '#0B0F19';
            ctx.fillRect(phX, phY, 30, 50);
            ctx.strokeStyle = '#EF4444';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(phX - 4, phY - 4, 38, 58);
            ctx.fillStyle = '#EF4444';
            ctx.fillRect(phX - 4, phY - 22, 118, 18);
            ctx.fillStyle = '#F9FAFB';
            ctx.font = '600 10px "JetBrains Mono", monospace';
            ctx.fillText('CELL PHONE 0.92', phX, phY - 9);
          }
        }

        // Driver Head & Synthetic 50 Facial Landmarks
        ctx.fillStyle = '#1E293B';
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(driverCenterX, driverCenterY, 46, 58, (p.roll * Math.PI) / 180, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (p.scenario !== 'no_face' && p.show50FaceLandmarks) {
          const isEyeAlert = p.ear < 0.22 || p.scenario === 'drowsy';
          const isMouthAlert = p.mar > 0.55 || p.scenario === 'yawning';
          const landmarkColor = isEyeAlert || isMouthAlert ? '#EF4444' : '#10B981';

          const eyeOpenPx = Math.max(1.5, (p.ear / 0.32) * 7.5);
          const leftEyeCenter = {
            x: driverCenterX - 16 + yawOffset * 0.35,
            y: driverCenterY - 10 + pitchOffset * 0.3,
          };
          const rightEyeCenter = {
            x: driverCenterX + 16 + yawOffset * 0.35,
            y: driverCenterY - 10 + pitchOffset * 0.3,
          };

          // Glasses frame when occlusion scenario
          if (p.scenario === 'occlusion') {
            ctx.strokeStyle = '#F59E0B';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(leftEyeCenter.x - 16, leftEyeCenter.y - 11, 28, 22);
            ctx.strokeRect(rightEyeCenter.x - 12, rightEyeCenter.y - 11, 28, 22);
            ctx.beginPath();
            ctx.moveTo(leftEyeCenter.x + 12, leftEyeCenter.y - 2);
            ctx.lineTo(rightEyeCenter.x - 12, rightEyeCenter.y - 2);
            ctx.stroke();
          }

          // Draw synthetic 6-point EAR polygons for both eyes
          [leftEyeCenter, rightEyeCenter].forEach((ec) => {
            const pts = [
              { x: ec.x - 10, y: ec.y },
              { x: ec.x - 5, y: ec.y - eyeOpenPx },
              { x: ec.x + 5, y: ec.y - eyeOpenPx },
              { x: ec.x + 10, y: ec.y },
              { x: ec.x + 5, y: ec.y + eyeOpenPx },
              { x: ec.x - 5, y: ec.y + eyeOpenPx },
            ];

            ctx.strokeStyle = isEyeAlert ? '#EF4444' : '#10B981';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            pts.forEach((pt, idx) => {
              if (idx === 0) ctx.moveTo(pt.x, pt.y);
              else ctx.lineTo(pt.x, pt.y);
            });
            ctx.closePath();
            ctx.stroke();

            pts.forEach((pt) => {
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, 2, 0, Math.PI * 2);
              ctx.fillStyle = landmarkColor;
              ctx.fill();
            });
          });

          // Draw synthetic 8-point MAR mouth contour
          const mouthCenter = {
            x: driverCenterX + yawOffset * 0.35,
            y: driverCenterY + 24 + pitchOffset * 0.3,
          };
          const mouthOpenPx = Math.max(2, p.mar * 22);
          const mouthPts = [
            { x: mouthCenter.x - 14, y: mouthCenter.y },
            { x: mouthCenter.x - 7, y: mouthCenter.y - mouthOpenPx * 0.7 },
            { x: mouthCenter.x, y: mouthCenter.y - mouthOpenPx },
            { x: mouthCenter.x + 7, y: mouthCenter.y - mouthOpenPx * 0.7 },
            { x: mouthCenter.x + 14, y: mouthCenter.y },
            { x: mouthCenter.x + 7, y: mouthCenter.y + mouthOpenPx * 0.7 },
            { x: mouthCenter.x, y: mouthCenter.y + mouthOpenPx },
            { x: mouthCenter.x - 7, y: mouthCenter.y + mouthOpenPx * 0.7 },
          ];
          ctx.strokeStyle = isMouthAlert ? '#EF4444' : '#10B981';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          mouthPts.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.closePath();
          ctx.stroke();

          mouthPts.forEach((pt) => {
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 1.8, 0, Math.PI * 2);
            ctx.fillStyle = isMouthAlert ? '#EF4444' : '#10B981';
            ctx.fill();
          });

          // Jawline and eyebrow dots to complete 50-pt aesthetic
          ctx.fillStyle = 'rgba(16, 185, 129, 0.65)';
          for (let a = -0.85; a <= 0.85; a += 0.22) {
            const jx = driverCenterX + Math.sin(a) * 42 + yawOffset * 0.2;
            const jy = driverCenterY + Math.cos(a) * 52;
            ctx.fillRect(jx - 1, jy - 1, 2, 2);
          }
        }

        // 3D Head Pose Axes (Synthetic)
        if (p.scenario !== 'no_face' && p.show3DHeadAxes) {
          const noseTip = {
            x: driverCenterX + yawOffset * 0.45,
            y: driverCenterY + 6 + pitchOffset * 0.45,
          };

          // Yaw axis (Red)
          ctx.strokeStyle = '#EF4444';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(noseTip.x, noseTip.y);
          ctx.lineTo(noseTip.x + 42 + yawOffset * 0.8, noseTip.y);
          ctx.stroke();

          // Pitch axis (Green)
          ctx.strokeStyle = '#10B981';
          ctx.beginPath();
          ctx.moveTo(noseTip.x, noseTip.y);
          ctx.lineTo(noseTip.x, noseTip.y - 42 + pitchOffset * 0.8);
          ctx.stroke();

          // Roll axis (Blue)
          ctx.strokeStyle = '#06B6D4';
          ctx.beginPath();
          ctx.moveTo(noseTip.x, noseTip.y);
          ctx.lineTo(noseTip.x - 26 + yawOffset * 0.6, noseTip.y + 22 - pitchOffset * 0.5);
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(noseTip.x, noseTip.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#F9FAFB';
          ctx.fill();
        }
      }

      // Calibration Oval Guide (for /calibration screen)
      if (p.showOvalGuide) {
        ctx.save();
        ctx.setLineDash([8, 6]);
        ctx.strokeStyle = p.ovalOutOfBounds ? '#F59E0B' : '#10B981';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.ellipse(w * 0.5, h * 0.46, 86, 112, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // HUD Corners Telemetry Overlay (if not compact)
      if (!p.compactMode) {
        // Top-Left Corner: Camera ID & Mode + Mirror Status
        ctx.fillStyle = 'rgba(11, 15, 25, 0.85)';
        ctx.fillRect(12, 12, 275, 26);
        ctx.strokeStyle = '#1F2937';
        ctx.lineWidth = 1;
        ctx.strokeRect(12, 12, 275, 26);
        ctx.font = '500 11px "JetBrains Mono", monospace';
        ctx.fillStyle = '#F9FAFB';
        ctx.fillText(
          `${p.cameraLabel} ${p.mirrorMode ? '[Gương]' : ''} ${hudSourceTag}`,
          18,
          29
        );

        // Top-Right Corner: Stage Latency Breakdown
        const trText = `Det: ${p.detMs.toFixed(1)}ms | Kpt: ${p.kptMs.toFixed(1)}ms | ST-GCN: ${p.stgcnMs.toFixed(1)}ms`;
        const trW = 295;
        ctx.fillStyle = 'rgba(11, 15, 25, 0.85)';
        ctx.fillRect(w - trW - 12, 12, trW, 26);
        ctx.strokeRect(w - trW - 12, 12, trW, 26);
        ctx.fillStyle = '#06B6D4';
        ctx.fillText(trText, w - trW - 2, 29);

        // Bottom-Left Corner: Mode & Status (simulated wording only when no real camera image is shown)
        const blText = hasRealAiData
          ? 'Luồng AI: Backend WebSocket (30 Hz) · Đang theo dõi'
          : frameSource
          ? 'Hình camera thật · Chưa có kết quả phân tích AI'
          : p.scenario === 'occlusion'
          ? 'Chế độ bù che khuất (PoseC3D/Heatmap): Đang bật'
          : 'Kính mắt: Không | Occluded Kpts: 2/17';
        const blW = hasRealAiData ? 330 : frameSource ? 300 : p.scenario === 'occlusion' ? 320 : 250;
        ctx.fillStyle = 'rgba(11, 15, 25, 0.85)';
        ctx.fillRect(12, h - 38, blW, 26);
        ctx.strokeRect(12, h - 38, blW, 26);
        ctx.font = '500 11px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = hasRealAiData ? '#10B981' : p.scenario === 'occlusion' ? '#F59E0B' : '#9CA3AF';
        ctx.fillText(blText, 20, h - 21);
      }

      animId = requestAnimationFrame(renderFrame);
    };

    animId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(animId);
  }, []);

  const borderColorClass =
    severity === 'DANGER'
      ? 'border-[#EF4444] animate-pulse'
      : severity === 'WARN'
      ? 'border-[#F59E0B]'
      : 'border-[#10B981]';

  return (
    <div
      data-testid="cabin-hud-viewport"
      data-severity={severity}
      data-scenario={scenario}
      className={`relative aspect-video w-full bg-[#000000] rounded-[8px] border-2 ${borderColorClass} overflow-hidden`}
    >
      <canvas
        ref={canvasRef}
        width={960}
        height={540}
        className="w-full h-full block object-cover"
      />
    </div>
  );
}
