# 🚗 CabinGuard AI (CabinSense)
### Real-Time Edge AI Driver Monitoring System (DMS) & Occupant Monitoring System (OMS)
*Lấy chuẩn tham chiếu an toàn **Euro NCAP 2024–2026** — Xử lý 100% tại biên (Privacy-by-Design), tối ưu cho suy luận thời gian thực.*

---

[![FastAPI](https://img.shields.io/badge/Backend-FastAPI_0.110+-009688.svg?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![Next.js](https://img.shields.io/badge/Frontend-Next.js_15-black.svg?logo=next.js&logoColor=white)](https://nextjs.org)
[![YOLOv11](https://img.shields.io/badge/CV-YOLOv11_+_MediaPipe-00FFFF.svg?logo=ultralytics&logoColor=black)](https://github.com/ultralytics/ultralytics)
[![Tests](https://img.shields.io/badge/Automated_Tests-141_Passed-10B981.svg)](#kiểm-thử--đánh-giá-testing--evaluation)
[![Compliance](https://img.shields.io/badge/Reference-Euro_NCAP_2026-green.svg)](https://www.euroncap.com)

---

## 📌 Tổng quan Dự án (Overview)

**CabinGuard AI (CabinSense)** là hệ thống Thị giác Máy tính biên (Edge AI Computer Vision) giám sát đồng thời trạng thái tài xế và an toàn khoang hành khách theo thời gian thực (**~30 FPS trên CPU**):

1. **Driver Monitoring System (DMS):** Phát hiện vi giấc ngủ (Microsleep), mệt mỏi mãn tính (PERCLOS 60s), ngáp ngủ (MAR), mất tập trung / quay đầu / cúi đầu (3D Head Pose `solvePnP`), kèm **hiệu chuẩn cá nhân 5 giây** theo từng tài xế và góc đặt camera.
2. **Occupant Monitoring System (OMS):** Theo dõi tối đa 5 người trong khoang xe qua 17 COCO Keypoints (`YOLOv11n-Pose`), định vị 5 ghế ngồi, kiểm tra dây an toàn 3 điểm quang học, và **xác nhận dùng điện thoại 2 tầng** (Pose Cue + `YOLOv11n` crop quanh tay giảm báo động giả).
3. **Hộp đen Bằng chứng số (Zero-Blocking Forensic Blackbox):** Bộ đệm `JpegRingBuffer` trong RAM (nhẹ gấp 10–20× raw frames) kết hợp worker nền `PyAV` tự động xuất clip **H.264 MP4 (`faststart`)** trước/sau 5 giây vi phạm, ảnh snapshot, chuỗi telemetry đồng bộ và cơ chế tự động dọn dữ liệu (Retention).
4. **Độ tin cậy & Bảo mật cấp Production:** Giám sát sức khỏe phần cứng camera (`CameraHealthMonitor` phát hiện mất tín hiệu, che ống kính, đứng hình bằng `blake2b`), tách biệt chặt chế độ thật và `DEMO_MODE`, khóa toàn bộ REST/WebSocket/Media bằng Bearer Token, One-time WS Ticket và HMAC-SHA256 Signed URLs.

---

## 🏗️ Kiến trúc Hệ thống (System Architecture)

```mermaid
flowchart TB
    subgraph Capture ["1. Thu nhận & Sức khỏe Camera (camera.py)"]
        CAM["Server Webcam (On-Demand)\nhoặc Browser Webcam (640x480 @ 30fps)"]
        RING["Drop-Oldest RingBuffer (N=2)\n(Chống trễ tích lũy FIFO)"]
        HEALTH["CameraHealthMonitor\n(Mất tín hiệu | Che ống kính | Đứng hình blake2b)"]
        JBUF["JpegRingBuffer (RAM)\n(JPEG Q=80, nhẹ gấp 10-20x raw frame)"]
    end

    subgraph AI_Pipeline ["2. Edge AI Inference Pipeline (pipeline.py)"]
        subgraph DMS_Branch ["DMS Engine (dms.py)"]
            MP["MediaPipe FaceLandmarker\n(478 3D Landmarks + 52 Blendshapes)"]
            BIO["50 Landmarks | EAR + MAR (Blendshape-reinforced)\n3D Head Pose (solvePnP + RQDecomp3x3)"]
            FILT["EMA Filter & Time-Weighted PERCLOS 60s\n(Raw EAR, 30s warmup, 10s absence reset)"]
            MP --> BIO --> FILT
        end

        subgraph OMS_Branch ["OMS Engine (oms.py + phone.py)"]
            YOLO_P["YOLOv11n-Pose (imgsz=320)\n17 COCO Keypoints + Person Bboxes"]
            OCC["Driver Binding + 5-Seat Topology\nOptical 3-Point Seatbelt + Pose Phone Cue"]
            PHONE["Two-Stage PhoneConfirmer\nYOLOv11n (class 67) trên ROI quanh tay\n(SHA-256 verified, 5Hz + 1s memory)"]
            YOLO_P --> OCC --> PHONE
        end

        MP -- "driver_hint (tâm mặt tài xế)" --> OCC
    end

    subgraph Decision ["3. Ra Quyết định & Hộp đen (fsm.py, recorder.py, retention.py)"]
        FSM["Safety FSM (Episode-based)\nSAFE | WARNING | CRITICAL | NO_FACE | CAMERA_FAULT"]
        REC["ClipRecorder Background Thread (PyAV)\nMã hóa H.264 MP4 (pre 5s + post 5s, faststart)"]
        DB[("SQLite (cabinguard.db)\nSettings | Calibrations | Events | Telemetry Series")]
        RET["Auto Retention Loop\n(30 ngày / Hạn mức 5GB)"]
    end

    subgraph Delivery ["4. Bảo mật & Dashboard (Next.js 15 / React 19 / TypeScript)"]
        WS["WebSocket /ws/monitor (~30Hz)\n(One-time Ticket + Origin Allow-list)"]
        API["Protected REST APIs & Signed Media URLs\n(Bearer Token + HMAC-SHA256 TTL 5p)"]
        HUD["HTML5 Canvas 2D HUD + Zod Validation\nBiometric Cards | 5-Seat OMS | Forensics | Web Audio"]
    end

    CAM --> RING & HEALTH & JBUF
    RING --> MP & YOLO_P
    FILT & OCC & PHONE & HEALTH --> FSM
    FSM -- "Mở / Đóng Episode" --> DB
    FSM -- "Trigger ClipJob" --> REC
    JBUF -- "Window [t-5s, t+5s]" --> REC
    REC --> DB
    RET --> DB
    FSM & FILT & OCC & PHONE --> WS
    DB --> API
    WS & API --> HUD
```

---

## ✨ Tính năng Cốt lõi (Key Features)

### 1. Driver Monitoring System (DMS — `backend/app/cv/dms.py`)
- **MediaPipe FaceLandmarker:** Trích xuất **478 điểm 3D** và **52 Blendshapes** (`MAX_FACES = 3`), lọc đúng khuôn mặt tài xế theo `DRIVER_ROI` và diện tích lớn nhất, rút gọn thành **50 Anatomical Landmarks** gửi lên HUD.
- **EAR & Microsleep:** Tính từ 6 điểm mi mắt trên/dưới mỗi mắt, củng cố bằng Blendshape `eyeBlinkLeft/Right` để chống méo góc nghiêng. Nhắm mắt liên tục $\ge 1.5\text{s}$ dưới ngưỡng (mặc định `0.22` hoặc ngưỡng cá nhân) $\to$ `CRITICAL (MICROSLEEP)`.
- **MAR & Yawning:** Tính từ 8 điểm viền môi trong, củng cố bằng Blendshape `jawOpen`. Ngáp liên tục $\ge 1.2\text{s}$ $\to$ `WARNING (YAWN)`.
- **3D Head Pose (`solvePnP` + `Rodrigues` + `RQDecomp3x3`):** Ước lượng góc Euler `(Yaw, Pitch, Roll)` từ 6 mốc giải phẫu 3D kèm xử lý gập nghiệm góc (`[-90°, 90°]`) và trừ bù góc lắp đặt camera. Quy ước thống nhất: `pitch < 0` là cúi đầu, `yaw > 0` là quay sang phải.
- **Time-Weighted PERCLOS 60s:** Tính tỷ lệ thời gian nhắm mắt trên **RAW EAR** (không dùng EMA để tránh sai lệch chớp mắt ngắn), độc lập với biến động FPS, có **warmup 30s** và tự **reset sau 10s mất mặt**.
- **Hiệu chuẩn cá nhân 5 giây (`calibration.py`):** Thực hiện trực tiếp trên luồng giám sát `/monitor`, lọc chớp mắt theo phân vị $P_{20}\text{–}P_{90}$ để đặt $\theta_{\text{EAR}} = \text{clamp}(0.75 \times \text{EAR}_{\text{baseline}}, 0.16, 0.28)$ và lưu góc gốc `(yaw_zero, pitch_zero)` vào SQLite.

### 2. Occupant Monitoring System (OMS — `oms.py` & `phone.py`)
- **Multi-Person Pose & Driver Binding:** `YOLOv11n-Pose` (17 COCO keypoints) nhận `driver_hint` từ MediaPipe để gắn chính xác 1 tài xế và gán ghế cho hành khách (`front_passenger`, `rear_left`, `rear_center`, `rear_right`).
- **Xác nhận Dùng điện thoại 2 tầng (Two-Stage Phone Confirmation):**
  - *Tầng 1 (Proposal):* Phân tích tư thế cơ sinh học (tay áp tai, tay gần miệng, 2 tay nhắn tin trước ngực) + bộ đếm Hysteresis 6 frames.
  - *Tầng 2 (Confirmation):* Chỉ khi Tầng 1 kích hoạt, mới cắt ô vuông ROI quanh tay chạy `YOLOv11n` (COCO class `67: cell phone`, trọng số kiểm tra **SHA-256**) mỗi `0.2s` với bộ nhớ che khuất `1.0s`. Giúp loại bỏ báo giả gãi đầu/uống nước mà **không tốn thêm CPU khi lái bình thường**.
- **Kiểm tra Dây an toàn 3 điểm Quang học:** Lấy 20 điểm mẫu dọc đường chéo vai–hông theo hình học ghế LHD, đo tương phản mép kép theo phương pháp tuyến và lọc mượt theo thời gian (`UNBELTED` khi liên tục $\ge 3.0\text{s}$).

### 3. Safety FSM, Sức khỏe Camera & Hộp đen Bằng chứng
- **Safety FSM 5 trạng thái (`fsm.py`):** `SAFE`, `WARNING`, `CRITICAL`, `NO_FACE` ($\ge 2.0\text{s}$), `CAMERA_FAULT` — quản lý sự kiện theo **Episode** (`episode_gap_sec = 3.0s`) để mỗi đợt vi phạm chỉ ghi đúng 1 bản ghi kèm thời điểm kết thúc (`ended_at`, `duration_sec`).
- **Camera Health Monitor (`camera.py`):** Phát hiện mất tín hiệu (`> 1.5s`), ống kính bị che/quá tối (`std < 6.0` trong `2.0s`), và cảm biến đứng hình (so sánh exact hash `blake2b` trong `3.0s` — không nhận nhầm tài xế ngủ gật bất động thành lỗi camera).
- **Hộp đen H.264 & Auto Retention (`recorder.py`, `retention.py`):** Đệm `JpegRingBuffer` trong RAM, mã hóa MP4 H.264 (`libx264`/`h264_mf`/`h264_nvenc`, `yuv420p`, `faststart`) ở background thread qua `PyAV`, lưu chuỗi telemetry ±5s vào SQLite và tự dọn dữ liệu cũ hơn 30 ngày / vượt trần 5GB.

### 4. Bảo mật & Tách biệt Môi trường (`security.py`, `config.py`)
- **REST API:** Yêu cầu `Authorization: Bearer <API_TOKEN>` (tự sinh token tạm khi chạy local nếu chưa đặt trong `.env`, so sánh chống timing-attack bằng `secrets.compare_digest`).
- **WebSocket:** Kiểm tra `Origin` allow-list (chống CSWSH) + **One-time Ticket** (TTL 30s qua `POST /api/ws/ticket`), giới hạn số client, giới hạn kích thước tin nhắn và kiểm tra độ phân giải ảnh JPEG trước khi decode (chống decompression bomb).
- **Forensic Media:** Phục vụ qua **HMAC-SHA256 Signed URLs** (TTL 5 phút, tên file UUID, kiểm tra Regex) thay vì `StaticFiles`.
- **An toàn cấu hình:** Ngưỡng FSM ràng buộc chặt qua Pydantic v2 (`Field(ge=..., le=...)`), nguồn camera giới hạn chỉ số thiết bị cục bộ `0..9` (chống SSRF), mọi tính năng mô phỏng đều bị khóa sau cờ `DEMO_MODE=false`.

---

## 💻 Phần cứng: Môi trường Dev/Demo vs. Triển khai Thực tế (Hardware Strategy)

Dự án tách bạch rõ giữa **môi trường phát triển/demo hiện tại** và **phần cứng mục tiêu khi đưa lên xe thực tế**:

| Giai đoạn | Phần cứng / Camera | Vai trò & Đặc điểm |
| :--- | :--- | :--- |
| **Hiện tại — Dev & Prototype** | Laptop / PC x86 (`AMD Ryzen 5` / `Intel Core`, 8–16 GB RAM, chạy CPU ~30 FPS) hoặc GPU rời `NVIDIA RTX` để train/benchmark + Webcam USB 640×480 @ 30fps | Tối ưu cho phát triển thuật toán, kiểm thử tự động, demo trực tiếp trên trình duyệt. *(Không dùng để gắn trực tiếp lên xe thương mại do TDP, kích thước, giá BOM và nhiệt độ khoang xe).* |
| **Giai đoạn Pilot — Đội xe vận tải (Aftermarket)** | **NVIDIA Jetson Orin Nano** (TensorRT INT8) hoặc **Rockchip RK3588S / RV1126** (NPU 2–6 TOPS, VPU H.264 phần cứng, 3–15W, tản nhiệt thụ động) + Camera NIR 940nm | Thiết bị trên xe chỉ chạy suy luận + còi tại chỗ, đẩy clip H.264 & sự kiện qua 4G/LTE về **Cloud Fleet Portal** (ứng dụng Next.js Dashboard này). |
| **Giai đoạn Production — Hãng xe (OEM)** | Automotive-grade SoC đạt chuẩn AEC-Q100 / ASIL-B (**TI TDA4VM / AM62A**, **Qualcomm Snapdragon Cockpit**, **NXP i.MX8M Plus**, 2–10W) + Camera **NIR 940nm Global Shutter** + **CAN-Bus** | Chạy runtime C++/NPU (INT8) độc lập với HMI, tích hợp tín hiệu tốc độ/số lùi từ CAN-Bus. |

---

## 🔬 Benchmark Thực tế trên Môi trường Dev (CPU-only)

Đo kiểm trực tiếp với pipeline thật trên **AMD Ryzen 5 6600H (CPU), 16 GB RAM, Webcam 640×480 @ 30 FPS**:

| Chỉ số | Giá trị đạt được | Mục tiêu Prototype |
| :--- | :--- | :--- |
| **Tốc độ khung hình (FPS)** | **30.0 FPS** (capped) | $\ge 25$ FPS |
| **Độ trễ suy luận (Inference Latency)** | **28.4 – 32.2 ms / frame** | $\le 40$ ms |
| **Mức chiếm dụng RAM** | **~350 MB** | $\le 1.0$ GB |
| **Ghi đĩa khi lái bình thường** | **0 MB/s** (chỉ ghi khi FSM mở sự kiện) | Zero disk thrashing |
| **Sai số góc đầu 3D (`solvePnP`)** | **$< 2.5^\circ$** | $< 5^\circ$ |

---

## 🚀 Hướng dẫn Cài đặt & Chạy Dự án (Quick Start)

### Yêu cầu môi trường
- **Python 3.12** (khuyến nghị tạo virtualenv trong `backend/.venv`)
- **Node.js 20 LTS+**
- **Webcam USB** (hoặc webcam tích hợp laptop)

### Bước 1: Clone dự án
```bash
git clone https://github.com/Thanhchinn/CabinSense.git
cd CabinSense
```

### Bước 2: Chạy Backend (Edge AI FastAPI Server)
```bash
cd backend
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# Linux/macOS:
# source .venv/bin/activate

# Cài đặt thư viện (đã khóa version + SHA-256 hash):
pip install --require-hashes -r requirements.txt

# Tải và kiểm tra SHA-256 cho 3 model weights (yolo11n-pose, yolo11n, face_landmarker):
python scripts/download_weights.py

# Khởi chạy server (mặc định bind 127.0.0.1:8000):
python run_server.py
```

> **Lưu ý về mã truy cập (`API_TOKEN`):** Nếu chưa tạo `backend/.env`, server sẽ tự sinh một mã truy cập tạm và in ra màn hình console lúc khởi động. Nhập mã này trên giao diện Dashboard hoặc cấu hình cố định `API_TOKEN=...` trong `backend/.env` (tham khảo `backend/.env.example`).

### Bước 3: Chạy Frontend (Next.js 15 Dashboard)
Mở terminal thứ hai:
```bash
cd frontend
npm install
npm run dev
```

Truy cập **[http://localhost:3000/monitor](http://localhost:3000/monitor)** (và tài liệu API tại **[http://localhost:8000/docs](http://localhost:8000/docs)**).

---

## 🧪 Kiểm thử & Đánh giá (Testing & Evaluation)

Dự án tích hợp bộ kiểm thử tự động chạy hoàn toàn cục bộ (**0 chi phí**, không cần camera vật lý):

```bash
# 1. Backend: 121 unit & integration tests (FSM, CV geometry, Phone confirmation, Camera lifecycle, H.264 Evidence, Security)
cd backend
pytest

# 2. Frontend: 20 unit & contract tests (Zod API/WS schemas, telemetry logic)
cd ../frontend
npm test

# 3. Golden-Video Evaluation (phát lại video chuẩn qua pipeline thật theo VideoClock, đo Recall & False Alarms/giờ)
cd ../backend
python evals/run_eval.py
```

*(Chi tiết kịch bản quay và định dạng nhãn 13 tình huống xem tại `backend/evals/golden/README.md`.)*

---

## 📂 Cấu trúc Thư mục Dự án

```text
CabinSense/
├── backend/                          # Edge AI Server (Python 3.12 + FastAPI)
│   ├── app/
│   │   ├── config.py                 # Pydantic-settings cấu hình & ràng buộc an toàn
│   │   ├── security.py               # Bearer Auth, One-time WS Ticket, Origin Check, HMAC Signed URLs
│   │   ├── database.py               # SQLite Manager (UTC ISO-8601, migration, retention queries)
│   │   ├── main.py                   # FastAPI app, REST APIs, WebSocket /ws/monitor
│   │   ├── core/
│   │   │   ├── camera.py             # CameraStream (Drop-Oldest N=2), JpegRingBuffer, CameraHealthMonitor
│   │   │   ├── pipeline.py           # PipelineSession (per-client) & SharedCameraPipeline (shared)
│   │   │   ├── fsm.py                # SafetyFSM (5 states, Episode-based deduplication)
│   │   │   ├── calibration.py        # Hiệu chuẩn 5s (P20-P90 EAR baseline + pose zeros)
│   │   │   ├── recorder.py           # ClipRecorder background thread (PyAV H.264 MP4)
│   │   │   └── retention.py          # Chính sách tự động dọn sự kiện & media theo ngày/dung lượng
│   │   └── cv/
│   │       ├── dms.py                # MediaPipe FaceLandmarker, EAR/MAR, solvePnP 3D Pose, PERCLOS
│   │       ├── oms.py                # YOLOv11n-Pose OMS, 5-seat mapping, Pose Cue, Optical Seatbelt
│   │       └── phone.py              # Two-stage YOLOv11n PhoneConfirmer (ROI crop + SHA-256 verify)
│   ├── evals/                        # Golden-Video Evaluation harness & 13 template labels
│   ├── scripts/
│   │   └── download_weights.py       # Script tự tải & xác thực SHA-256 cho 3 model weights
│   ├── tests/                        # 121 pytest tests
│   ├── weights/                      # Model weights cục bộ (gitignored, tải bằng download_weights.py)
│   ├── requirements.in / .txt        # Dependencies khóa phiên bản & hash
│   └── run_server.py                 # Entrypoint Uvicorn
├── frontend/                         # Next.js 15 + React 19 + TypeScript Dashboard
│   ├── app/                          # 9 màn hình: /, /monitor, /events, /events/[id], /calibration,
│   │                                 # /settings, /pipeline, /benchmark, /upload
│   ├── components/                   # CabinHudCanvas.tsx (HUD 2D), TopNavbar, LandingView, PipelineView
│   ├── lib/                          # api-client.ts (Zod contracts), cabinguard-context, logic, auth-token
│   └── __tests__/                    # 20 Vitest tests
├── data/                             # Lưu trữ cục bộ (gitignored): events/*.mp4, snapshots/*.jpg, cabinguard.db
└── README.md
```

---

## 📡 Danh mục API & WebSocket Chính

*Tất cả endpoint `/api/*` yêu cầu `Authorization: Bearer <API_TOKEN>` (trừ `/health` và `/api/media/*` dùng chữ ký HMAC).*

| Phương thức | Endpoint | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/health` | Public liveness probe (không lộ thông tin camera/tài xế) |
| `POST` | `/api/ws/ticket` | Cấp one-time ticket (TTL 30s) để mở WebSocket |
| `WS` | `/ws/monitor?ticket=...` | Luồng Telemetry ~30Hz + lệnh hiệu chuẩn trực tiếp (`{"action": "calibrate"}`) |
| `GET` | `/api/system/status` | Trạng thái camera, FPS, độ trễ, số client, trạng thái tài xế |
| `POST` | `/api/camera/start` \| `stop` \| `source` | Điều khiển vòng đời camera On-Demand và đổi device index (`0..9`) |
| `GET` \| `PUT` | `/api/settings` | Đọc / cập nhật ngưỡng an toàn (có ràng buộc biên Pydantic v2) |
| `GET` | `/api/events` \| `/api/events/{id}` | Danh sách & chi tiết hồ sơ sự kiện kèm chuỗi telemetry và Signed Media URLs |
| `GET` | `/api/media/{events\|snapshots}/{file}` | Phục vụ clip MP4 / ảnh snapshot qua HMAC-SHA256 Signed URL (TTL 5 phút) |
| `POST` | `/api/calibration/apply` | Lưu và áp dụng hồ sơ hiệu chuẩn cá nhân hóa |

---

## 🗺️ Lộ trình Phát triển Tiếp theo (Roadmap)

- [x] **Core Edge AI Pipeline:** MediaPipe DMS + YOLOv11n-Pose OMS + Two-Stage YOLOv11n Phone Confirmation + Safety FSM + H.264 Blackbox + 5s Live Calibration.
- [x] **Security & Quality Gate:** Bearer/WS-Ticket/HMAC Media, Anti-DoS/SSRF, Auto Retention, 141 Automated Tests, Golden-Video Eval harness.
- [ ] **Đo kiểm thực địa (Golden Videos):** Quay trọn bộ 13 kịch bản thực tế (ngày/đêm/đeo kính) đạt mục tiêu Recall $\ge 90\%$, báo giả $\le 1\text{ lần/giờ}$.
- [ ] **Nâng cấp CV Production:** Huấn luyện classifier nhẹ (MobileNetV3/ShuffleNet) thay thế heuristic dây an toàn quang học; tích hợp multi-object tracker (ByteTrack) giữ `track_id` ổn định xuyên frame.
- [ ] **Triển khai Edge Hardware thật:** Export ONNX / TensorRT INT8 chạy trên **Jetson Orin Nano / Rockchip RK3588**, tích hợp camera **NIR 940nm** và đọc vận tốc/số lùi từ **CAN-Bus**; chuyển backbone sang giấy phép thương mại thân thiện (Apache-2.0/MIT) khi thương mại hóa.

---

## 👤 Tác giả

- **Dự án:** CabinGuard AI (CabinSense)
- **Repository:** [https://github.com/Thanhchinn/CabinSense](https://github.com/Thanhchinn/CabinSense)
- **Tác giả:** [Thanhchinn](https://github.com/Thanhchinn)
