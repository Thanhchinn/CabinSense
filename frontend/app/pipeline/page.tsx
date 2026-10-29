import type { Metadata } from 'next';
import PipelineView from '@/components/PipelineView';

export const metadata: Metadata = {
  title: 'Kiến Trúc Pipeline AI & Danh Mục Mô Hình — CabinGuard AI',
  description:
    'Sơ đồ chi tiết luồng xử lý 3 tầng Edge AI (Detection, 50 Landmarks, 17 Keypoints, ST-GCN), tensor shapes và công thức tính toán EAR, MAR, PERCLOS.',
};

export default function PipelinePage() {
  return <PipelineView />;
}
