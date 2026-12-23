import type { Metadata } from 'next';
import LandingView from '@/components/LandingView';

export const metadata: Metadata = {
  title: 'CabinGuard AI — In-Cabin DMS & OMS Edge AI System',
  description:
    'Hệ thống Edge AI Giám sát Tài xế (DMS) & Hành khách Khoang lái (OMS) thời gian thực với MediaPipe FaceLandmarker, YOLOv11n-Pose, xác nhận điện thoại 2 tầng và hộp đen H.264.',
};

export default function HomePage() {
  return <LandingView />;
}
