# 🚗 CabinGuard AI (CabinSense)
### Edge AI In-Cabin Driver Monitoring System (DMS) & Occupant Monitoring System (OMS)
*Tuân thủ tiêu chuẩn an toàn **Euro NCAP 2024–2026** và Tối ưu hóa suy luận thời gian thực trên Thiết bị biên (Edge Computing).*

---

[![FastAPI](https://img.shields.io/badge/Backend-FastAPI_0.110-009688.svg?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![Next.js](https://img.shields.io/badge/Frontend-Next.js_14-black.svg?logo=next.js&logoColor=white)](https://nextjs.org)
[![YOLOv11](https://img.shields.io/badge/AI_Model-YOLO11_Pose-00FFFF.svg?logo=ultralytics&logoColor=black)](https://github.com/ultralytics/ultralytics)
[![Euro NCAP](https://img.shields.io/badge/Compliance-Euro_NCAP_2026-green.svg)](https://www.euroncap.com)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

---

## 📌 Giới thiệu Dự án (Overview)

**CabinGuard AI (CabinSense)** là nền tảng thị giác máy tính biên (Edge AI Computer Vision) tích hợp trong khoang lái xe thông minh. Hệ thống giám sát đồng thời:
1. **Driver Monitoring System (DMS)**: Nhận diện trạng thái tài xế (mệt mỏi, ngủ gật, mất tập trung, ngáp ngủ, quay đầu nhìn gương/cúi đầu, rời khỏi ghế lái).
2. **Occupant Monitoring System (OMS)**: Theo dõi toàn bộ hành khách trong khoang, tự động định vị ghế ngồi (5 vị trí), kiểm tra thắt dây an toàn, và phát hiện tài xế sử dụng điện thoại bằng hình học sinh trắc động học (Biomechanical Keypoints).
3. **Hộp đen bằng chứng số (Forensic Event Blackbox)**: Bộ nhớ đệm RAM vòng tròn (Circular Buffer 150 frames = 5 giây) tự động ghi hình và xuất video MP4 trích xuất bằng chứng trước/sau khi xảy ra vi phạm an toàn mà không làm nghẽn ổ đĩa.

---

## 🏗️ Kiến trúc Hệ thống (System Architecture)

```mermaid
flowchart TB
    subgraph Hardware ["Thiết bị Thu nhận & Xử lý (Edge Hardware)"]
        CAM["Webcam / IR Camera\n(640x480 / 1280x720 @ 30fps)"]
        CPU_GPU["Edge Compute Unit\n(AMD Ryzen 5 / Intel Core / NVIDIA RTX / Jetson)"]
    end

    subgraph Backend ["Edge AI Backend (Python 3.12 / FastAPI)"]
        CS["CameraStream Thread\n(Drop-Oldest RingBuffer N=2)"]
        CB["Circular RAM Buffer\n(150 frames = 5s MP4)"]
        YOLO["YOLOv11n-Pose Model\n(17 COCO Keypoints)"]
        
        subgraph DMS_Pipeline ["DMS Engine (dms.py)"]
            LANDMARKS["50 Facial Landmarks Topology"]
            EAR["Eye Aspect Ratio (EAR)"]
            MAR["Mouth Aspect Ratio (MAR)"]
            PNP["3D Head Pose (solvePnP + RQDecomp)"]
            PERCLOS["PERCLOS 60s Rolling Window"]
            EMA["EMA Temporal Smoothing"]
        end

        subgraph OMS_Pipeline ["OMS Engine (oms.py)"]
            SEATS["Cabin Seating Topology (5 seats)"]
            PHONE["Biomechanical Phone Detection"]
            BELT["Seatbelt Line Check"]
        end

        FSM["Safety Finite State Machine (fsm.py)\n(SAFE | WARNING | CRITICAL | NO_FACE)"]
        DB[("SQLite Database\n(cabinguard.db)")]
    end

    subgraph Frontend ["Web Dashboard (Next.js 14 / TypeScript)"]
        HUD["HTML5 Canvas HUD\n(50 Landmarks + 17 Keypoints)"]
        WS_CLIENT["WebSocket Client (/ws/monitor)"]
        CARDS["Telemetry & Biometric Cards\n(EAR, MAR, PERCLOS, Yaw/Pitch)"]
        CTRL["Controls (Mirror Mode, Sensitivity, Buzzer)"]
    end

    CAM --> CS
    CS --> CB
    CS --> YOLO
    YOLO --> DMS_Pipeline
    YOLO --> OMS_Pipeline
    DMS_Pipeline --> FSM
    OMS_Pipeline --> FSM
    FSM -- "Trigger Violation" --> CB
    CB -- "Export Clip" --> DB
    FSM --> DB
    FSM & DMS_Pipeline & OMS_Pipeline -- "30 FPS Telemetry" --> WS_CLIENT
    WS_CLIENT --> HUD & CARDS
```

---

## ✨ Tính năng Cốt lõi (Key Features)

### 1. Driver Monitoring System (DMS)
- **50 Facial Landmarks Topology**: Dựng lưới 50 điểm neo sinh trắc học theo giải phẫu khuôn mặt (lông mày, sống mũi, 2 mắt, vành môi ngoài & trong) bám theo cử động thời gian thực.
- **EAR (Eye Aspect Ratio)**: Phân tích 6 điểm mi mắt trên và dưới. Phát hiện chớp mắt tự nhiên vs. nhắm mắt ngủ gật.
- **Microsleep Detection**: Kích hoạt báo động khẩn cấp khi $EAR < 0.22$ kéo dài liên tục $\ge 1.5$ giây theo tiêu chuẩn Euro NCAP.
- **MAR (Mouth Aspect Ratio)**: Đo độ mở của 8 điểm khoang môi trong để nhận diện ngáp ngủ kéo dài $\ge 1.2$ giây.
- **3D Head Pose (Perspective-n-Point - PnP)**: Sử dụng ma trận góc quay Euler (Yaw, Pitch, Roll) phân rã qua `RQDecomp3x3` xác định chính xác góc nhìn tài xế:
  - Quay đầu sang trái/phải $> 25^\circ \to$ Cảnh báo mất tập trung.
  - Cúi đầu nhìn điện thoại $> 18^\circ \to$ Cảnh báo nhìn lệch hướng.
- **PERCLOS 60s Sliding Window**: Tính tỷ lệ thời gian mắt nhắm trong cửa sổ trượt 60 giây gần nhất. Ngưỡng $\ge 15\%$ kích hoạt cảnh báo buồn ngủ mãn tính.
- **Lọc mượt tín hiệu (EMA Filter)**: Chống rung nhiễu và nhảy góc đột ngột do ánh sáng.

### 2. Occupant Monitoring System (OMS)
- **Multi-Person Tracking**: Theo dõi đồng thời lên đến 5 người trong khoang xe qua 17 khớp xương COCO của YOLOv11-Pose.
- **Cabin Seat Assignment**: Tự động gán vị trí ngồi: `driver` (ghế lái), `front_passenger` (ghế phụ trước), `rear_left`, `rear_center`, `rear_right` (hàng ghế sau).
- **Phát hiện Dùng điện thoại (Biomechanical Phone Use)**: Nhận diện cử chỉ tay cầm điện thoại áp sát tai hoặc che miệng mà không cần cảm biến phụ trợ.
- **Kiểm tra Dây an toàn**: Định vị dây chéo qua ngực và phát hiện hành khách không cài dây.

### 3. Safety Finite State Machine (FSM)
- **4 Cấp độ An toàn**:
  - 🟢 **SAFE**: Trạng thái lái xe an toàn, tỉnh táo.
  - 🟡 **WARNING**: Cảnh báo nhắc nhở (Ngáp ngủ $\ge 1.2$s, Nhìn lệch hướng $\ge 1.5$s, Hành khách chưa cài dây $\ge 3$s).
  - 🔴 **CRITICAL**: Nguy hiểm cấp bách (Ngủ gật Microsleep $\ge 1.5$s, Dùng điện thoại $\ge 1.2$s, PERCLOS $\ge 15\%$).
  - ⚪ **NO_FACE**: Mất dấu tài xế hoặc camera bị che khuất $\ge 2.0$s.
- **Chống spam cảnh báo (Cooldown 4.0s)**: Loại bỏ báo động lặp lại liên tục trong cùng một đợt vi phạm.

### 4. Hộp đen Bằng chứng số (Forensic Evidence Buffer)
- Bộ nhớ đệm RAM tròn (Circular RAM Buffer) giữ sẵn 150 frames (5 giây gần nhất).
- Khi có vi phạm an toàn, hệ thống tự động xuất clip MP4 (2.5 giây trước + 2.5 giây sau vi phạm) lưu vào `data/events/`.
- Chụp kèm ảnh tĩnh độ nét cao (`data/snapshots/`) và ghi nhật ký chuỗi số liệu vi phạm (Telemetry Series) vào SQLite.

### 5. Giao diện Giám sát Trực quan (Next.js Dashboard)
- **Cabin HUD Canvas**: Vẽ phủ khung xương 17 keypoints và lưới 50 facial landmarks với màu sắc theo cấp độ an toàn.
- **Chế độ Lật gương (Mirror Mode)**: Đảo chiều video ngang mô phỏng góc nhìn gương chiếu hậu xe hơi.
- **Đồng bộ hóa 30Hz**: Chỉ báo trạng thái kết nối WebSocket thời gian thực (`Backend: 30Hz` vs `Chế độ mô phỏng`).
- **Thang đo sinh trắc học trực quan**: EAR, MAR, PERCLOS, đồng hồ góc quay Yaw/Pitch/Roll.

---

## 💻 Yêu cầu Hệ thống (System Requirements)

| Tiêu chí | Cấu hình Tối thiểu | Cấu hình Khuyến nghị |
| :--- | :--- | :--- |
| **Hệ điều hành** | Windows 10/11 (64-bit), Ubuntu 22.04 LTS, macOS | Windows 11 / Ubuntu 22.04 |
| **Bộ vi xử lý (CPU)** | Intel Core i5 Gen 8 / AMD Ryzen 5 3600 (4 cores) | AMD Ryzen 5 5600H+ / Intel Core i7 11th+ (6+ cores) |
| **Bộ nhớ RAM** | 8 GB RAM | 16 GB RAM DDR4/DDR5 |
| **Card đồ họa (GPU)**| Chạy mượt trên **CPU** (Latency ~30ms với YOLO11n) | NVIDIA GTX 1650 / RTX 3050+ (CUDA 12+) |
| **Camera** | Webcam USB 720p @ 30 FPS | Webcam USB 1080p @ 30 FPS hoặc IR Camera |
| **Môi trường Code** | Python 3.10 – 3.12, Node.js 18.17+ | Python 3.12, Node.js 20 LTS |

---

## 🚀 Hướng dẫn Cài đặt & Chạy Dự án (Quick Start)

### Bước 1: Clone kho mã nguồn về máy
```bash
git clone https://github.com/Thanhchinn/CabinSense.git
cd CabinSense
```

---

### Bước 2: Cài đặt và Chạy Backend (Edge AI Python)

1. **Mở một cửa sổ Terminal (PowerShell / Command Prompt / Bash):**
   ```bash
   # Di chuyển vào thư mục backend hoặc ở thư mục gốc
   cd CabinSense
   ```

2. **Cài đặt các thư viện cần thiết (nếu chưa có):**
   ```bash
   pip install -r backend/requirements.txt
   ```
   *Danh sách gói chính: `fastapi`, `uvicorn[standard]`, `websockets`, `opencv-python`, `ultralytics`, `numpy`, `scipy`, `pydantic`.*

3. **Khởi chạy máy chủ Backend:**
   ```bash
   python backend/run_server.py
   ```

   **Dấu hiệu chạy thành công:**
   ```text
   ============================================================
     CabinGuard AI - Edge AI Driver & Occupant Monitoring Server
     Running on: http://localhost:8000
     WebSocket:  ws://localhost:8000/ws/monitor
     API Docs:   http://localhost:8000/docs
   ============================================================
   [CabinGuard AI] Initializing Edge AI Server...
   [CabinGuard AI] Loading YOLOv11-Pose from backend/weights/yolo11n-pose.pt...
   [CabinGuard AI] Model warmed up successfully!
   [CabinGuard AI] Starting CameraStream on index 0...
   [CameraStream] Opened source 0 at 640x480
   INFO:     Uvicorn running on http://0.0.0.0:8000
   ```

---

### Bước 3: Cài đặt và Chạy Frontend (Next.js Dashboard)

1. **Mở thêm một cửa sổ Terminal thứ hai:**
   ```bash
   cd CabinSense/frontend
   ```

2. **Cài đặt các gói npm:**
   ```bash
   npm install
   ```

3. **Khởi chạy máy chủ phát triển:**
   ```bash
   npm run dev
   ```

   **Dấu hiệu chạy thành công:**
   ```text
   ▲ Next.js 14.x.x
   - Local:        http://localhost:3000
   - Network:      http://...:3000
   ✓ Ready in 1500ms
   ```

---

### Bước 4: Mở Trình duyệt và Trải nghiệm

Mở trình duyệt (Chrome, Edge) và truy cập:
👉 **[http://localhost:3000/monitor](http://localhost:3000/monitor)**

1. **Quan sát HUD:**
   - Bạn sẽ thấy góc trên HUD hiển thị huy hiệu xanh: **`Backend: 30Hz`** (kết nối trực tiếp với Python AI Engine).
   - Lưới **50 điểm Facial Landmarks** màu xanh/vàng/đỏ bám theo mắt, mũi, miệng của bạn.
   - Nút **"Lật gương"** (Mirror Mode) để lật chiều camera theo ý muốn.

2. **Thử nghiệm các tình huống an toàn:**
   - 😴 **Thử nhắm mắt trong 1.5 giây:** Còi cảnh báo kích hoạt, trạng thái chuyển sang **`CRITICAL: Ngủ gật nguy hiểm!`**, và đoạn video MP4 5 giây tự động được lưu vào `data/events/MICROSLEEP_*.mp4`.
   - 👀 **Thử quay mặt sang trái/phải hoặc cúi gầm mặt quá 1.5 giây:** Hệ thống cảnh báo màu vàng **`WARNING: Mất tập trung! Nhìn lệch hướng`**.
   - 📱 **Thử đưa tay lên tai giả vờ nghe điện thoại:** Hệ thống nhận diện tư thế và phát cảnh báo **`CRITICAL: Sử dụng điện thoại khi lái xe`**.

3. **Xem Bằng chứng & Tài liệu API:**
   - Xem tài liệu Swagger API tại: **[http://localhost:8000/docs](http://localhost:8000/docs)**
   - Xem danh sách sự kiện vi phạm đã lưu: **[http://localhost:8000/api/events](http://localhost:8000/api/events)**
   - Thư mục chứa video clip MP4: `data/events/`
   - Thư mục chứa ảnh tĩnh snapshot: `data/snapshots/`

---

## 📂 Cấu trúc Thư mục Dự án (Project Structure)

```text
CabinSense/
├── backend/                        # Máy chủ Edge AI Python (FastAPI + YOLOv11)
│   ├── app/
│   │   ├── core/
│   │   │   ├── camera.py           # Threaded Video Capture, Drop-Oldest, Circular RAM Buffer
│   │   │   └── fsm.py              # Safety Finite State Machine (Euro NCAP rules)
│   │   ├── cv/
│   │   │   ├── dms.py              # 50 Landmarks, EAR, MAR, 3D Head Pose (solvePnP), PERCLOS
│   │   │   └── oms.py              # 17 Keypoints, Seat Assignment, Biomechanical Phone Check
│   │   ├── database.py             # Quản lý cơ sở dữ liệu SQLite (cabinguard.db)
│   │   └── main.py                 # FastAPI app, WebSocket /ws/monitor, REST APIs
│   ├── weights/
│   │   └── yolo11n-pose.pt         # Trọng số mô hình YOLOv11n-Pose
│   ├── requirements.txt            # Danh sách thư viện Python
│   ├── run_server.py               # Script khởi chạy máy chủ backend
│   └── test_stream.py              # Script kiểm tra luồng WebSocket độc lập
├── frontend/                       # Bảng điều khiển Web Next.js 14
│   ├── app/
│   │   ├── monitor/page.tsx        # Màn hình Giám sát trực tiếp (HUD + Live AI Telemetry)
│   │   ├── events/page.tsx         # Màn hình Nhật ký Sự kiện vi phạm
│   │   ├── events/[id]/page.tsx    # Xem chi tiết video bằng chứng 5s & đồ thị Telemetry
│   │   ├── calibration/page.tsx    # Màn hình Hiệu chuẩn baseline sinh trắc tài xế
│   │   ├── settings/page.tsx       # Màn hình Cài đặt ngưỡng cảnh báo & phần cứng
│   │   ├── pipeline/page.tsx       # Màn hình Kiến trúc Pipeline & Chẩn đoán AI
│   │   ├── benchmark/page.tsx      # Màn hình Đo kiểm hiệu năng (FPS, Latency, CPU/GPU)
│   │   └── upload/page.tsx         # Màn hình Tải video ngoại tuyến để phân tích
│   ├── components/
│   │   ├── CabinHudCanvas.tsx      # Canvas vẽ 50 Landmarks, 17 Keypoints, Bounding Box
│   │   └── TopNavbar.tsx           # Thanh điều hướng trên cùng
│   ├── lib/
│   │   ├── cabinguard-logic.ts     # TypeScript Interfaces & Telemetry data contracts
│   │   └── cabinguard-context.tsx  # React Context quản lý trạng thái hệ thống
│   └── package.json
├── data/
│   ├── events/                     # Thư mục lưu các file MP4 bằng chứng 5 giây vi phạm
│   ├── snapshots/                  # Thư mục lưu ảnh JPG độ phân giải cao tại thời điểm vi phạm
│   └── cabinguard.db               # Database SQLite lưu cấu hình & lịch sử sự kiện
├── DANH_GIA_CHI_TIET_DU_AN_CABINGUARD_AI.md              # Báo cáo đánh giá khả thi & Euro NCAP
├── PHAN_TICH_CHI_TIET_LUONG_VA_DIEM_MANH_YEU_CAC_TRANG.md # Đánh giá chi tiết 9 màn hình chức năng
├── LuongHD.md                      # Đặc tả kỹ thuật và yêu cầu thuật toán gốc
├── .gitignore
└── README.md
```

---

## 📡 Danh mục REST API & WebSocket

| Phương thức | Đường dẫn Endpoint | Mô tả chức năng |
| :--- | :--- | :--- |
| `WS` | `/ws/monitor` | Luồng WebSocket truyền dữ liệu Telemetry tốc độ cao (~30 FPS) |
| `GET` | `/api/system/status` | Kiểm tra tình trạng phần cứng, FPS, độ trễ suy luận và camera |
| `GET` | `/api/settings` | Lấy danh sách cấu hình ngưỡng an toàn hiện tại |
| `PUT` | `/api/settings` | Cập nhật ngưỡng an toàn (EAR, MAR, PERCLOS, góc Yaw/Pitch) |
| `GET` | `/api/events` | Lấy danh sách các sự kiện vi phạm an toàn đã ghi nhận trong SQLite |
| `GET` | `/api/events/{id}` | Lấy chi tiết 1 sự kiện kèm chuỗi telemetry -2500ms đến +2500ms |
| `POST` | `/api/calibration/apply` | Áp dụng hồ sơ hiệu chuẩn cá nhân hóa cho tài xế |
| `POST` | `/api/camera/source` | Chuyển đổi nguồn camera (Webcam index hoặc file video test) |
| `GET` | `/data/events/{file}` | Phát lại video clip MP4 5 giây bằng chứng |
| `GET` | `/data/snapshots/{file}` | Xem ảnh snapshot tại thời điểm xảy ra sự kiện |

---

## 🔬 Benchmark Hiệu năng Thực tế (Hardware Benchmark)

Được đo kiểm trực tiếp trên máy tính thử nghiệm:
- **CPU**: AMD Ryzen 5 6600H (6 Cores, 12 Threads, up to 4.5 GHz)
- **RAM**: 16 GB DDR5
- **Camera**: USB Webcam 640x480 @ 30 FPS

| Chỉ số Đo lường | Giá trị Đạt được | Tiêu chuẩn Đặt ra | Trạng thái |
| :--- | :--- | :--- | :--- |
| **Tốc độ Khung hình (Framerate)** | **30.0 FPS** (Capped) | $\ge 25$ FPS | ✅ Đạt xuất sắc |
| **Độ trễ Suy luận AI (Latency)** | **28.4 ms – 32.2 ms** | $\le 40$ ms | ✅ Thời gian thực |
| **Mức chiếm dụng RAM** | ~350 MB | $\le 1.0$ GB | ✅ Siêu nhẹ |
| **Tần suất ghi đĩa** | 0 MB/s (Chỉ ghi khi có sự kiện vi phạm) | Zero disk thrashing | ✅ Bảo vệ ổ cứng |
| **Độ chính xác Head Pose** | Sai số $< 2.5^\circ$ (solvePnP + RQDecomp) | Sai số $< 5^\circ$ | ✅ Độ tin cậy cao |

---

## 👥 Tác giả & Đóng góp (Authors)
- **Dự án**: CabinGuard AI (CabinSense) - In-Cabin Safety Monitoring
- **Repository**: [https://github.com/Thanhchinn/CabinSense.git](https://github.com/Thanhchinn/CabinSense.git)
- **Tác giả**: [Thanhchinn](https://github.com/Thanhchinn)

---
*Dự án được xây dựng và phát triển với mục tiêu nâng cao an toàn giao thông thông minh, ứng dụng thị giác máy tính biên giải quyết bài toán buồn ngủ và mất tập trung khi lái xe.*
