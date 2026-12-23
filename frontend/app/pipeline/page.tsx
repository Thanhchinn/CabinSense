import type { Metadata } from 'next';
import PipelineView from '@/components/PipelineView';

export const metadata: Metadata = {
  title: 'Kiến Trúc Pipeline AI & Danh Mục Mô Hình — CabinGuard AI',
  description:
    'Sơ đồ chi tiết luồng xử lý Edge AI thực tế (MediaPipe FaceLandmarker, YOLOv11n-Pose, Two-Stage YOLOv11n PhoneConfirmer, Safety FSM, PyAV H.264) và công thức EAR, MAR, PERCLOS.',
};

export default function PipelinePage() {
  return <PipelineView />;
}
