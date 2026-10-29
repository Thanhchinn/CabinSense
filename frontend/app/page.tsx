import type { Metadata } from 'next';
import LandingView from '@/components/LandingView';

export const metadata: Metadata = {
  title: 'CabinGuard AI — In-Cabin DMS & OMS Edge AI System',
  description:
    'Hệ thống AI Giám sát Tài xế (DMS) & Hành khách Khoang lái (OMS) thời gian thực kết hợp 50 facial landmarks, 17 keypoints COCO và tối ưu TensorRT FP16.',
};

export default function HomePage() {
  return <LandingView />;
}
