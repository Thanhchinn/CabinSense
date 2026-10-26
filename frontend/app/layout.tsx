import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { CabinGuardProvider } from '@/lib/cabinguard-context';
import TopNavbar from '@/components/TopNavbar';

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'CabinGuard AI — In-Cabin DMS & OMS',
  description:
    'Hệ thống AI Giám sát Tài xế (DMS) & Hành khách Khoang lái (OMS) thời gian thực kèm công cụ Benchmark Edge AI (PyTorch / ONNX / TensorRT).',
  openGraph: {
    title: 'CabinGuard AI — In-Cabin DMS & OMS',
    description:
      'Hệ thống AI Giám sát Tài xế (DMS) & Hành khách Khoang lái (OMS) thời gian thực kèm công cụ Benchmark Edge AI (PyTorch / ONNX / TensorRT).',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'CabinGuard AI — In-Cabin DMS & OMS',
    description:
      'Hệ thống AI Giám sát Tài xế (DMS) & Hành khách Khoang lái (OMS) thời gian thực kèm công cụ Benchmark Edge AI (PyTorch / ONNX / TensorRT).',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`${jakarta.variable} ${jetbrainsMono.variable} dark`}>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-[#0B0F19] text-[#F9FAFB] font-sans antialiased selection:bg-[#06B6D4]/30 selection:text-[#F9FAFB] flex flex-col"
      >
        <CabinGuardProvider>
          <TopNavbar />
          <div className="flex-1 flex flex-col">{children}</div>
        </CabinGuardProvider>
      </body>
    </html>
  );
}
