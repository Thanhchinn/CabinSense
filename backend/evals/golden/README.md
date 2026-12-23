# Bộ video chuẩn (golden videos)

Bộ video chuẩn dùng để đo độ chính xác của pipeline giám sát. Mỗi clip được phát lại qua **đúng pipeline thật** (YOLO-Pose, MediaPipe, OMS, FSM, theo dõi sức khỏe camera), theo thời gian của video. Sự kiện hệ thống phát hiện được so với sự kiện mong đợi trong file nhãn.

> ⚠️ Video có khuôn mặt, tức là dữ liệu cá nhân. Các file `*.mp4/avi/mov/mkv/webm` trong thư mục này đã được `.gitignore` chặn, **không commit lên git**. Chỉ commit file nhãn `.json`.

## 1. Quay clip

- Dùng **đúng camera, đúng vị trí và góc lắp** sẽ dùng thật. Độ phân giải 640×480 trở lên, khoảng 30 FPS.
- Mỗi clip dài khoảng 15 giây (clip 01 và 09 khoảng 20–25 giây). Ngồi đúng tư thế lái ngay từ giây 0.
- **Hành vi bắt đầu ở đúng giây thứ 5.** Mở đồng hồ bấm giờ trên điện thoại đặt ngoài khung hình, hoặc nhờ người đếm.
- Đặt tên file đúng như cột "Tên file" bên dưới, lưu vào chính thư mục này (`backend/evals/golden/`).

| Tên file | Kịch bản | Kỳ vọng |
|---|---|---|
| `01_baseline_alert.mp4` | Lái bình thường 20 giây, chớp mắt tự nhiên | Không báo gì |
| `02_microsleep.mp4` | Giây 5: nhắm mắt 2,5 giây rồi mở | Vi giấc ngủ |
| `03_head_down_phone.mp4` | Giây 5: cúi đầu khoảng 30° nhìn xuống đùi 4 giây | Mất tập trung |
| `04_head_up.mp4` | Giây 5: ngẩng đầu 4 giây | Không báo |
| `05_turn_left_right.mp4` | Giây 5: quay trái 45° 3 giây; giây 12: quay phải 45° 3 giây | 2 lần mất tập trung |
| `06_yawn.mp4` | Giây 5: ngáp thật | Ngáp |
| `07_phone_call.mp4` | Giây 5: áp điện thoại vào tai 5 giây | Dùng điện thoại |
| `08_texting.mp4` | Giây 5: hai tay nhắn tin trước ngực 5 giây | Dùng điện thoại |
| `09_hand_to_face_no_phone.mp4` | Giây 5 gãi đầu, giây 10 uống nước, giây 15 chỉnh kính | Không báo |
| `10a_seatbelt_fastened.mp4` | Thắt dây an toàn suốt clip | Không báo |
| `10b_seatbelt_unfastened.mp4` | Không thắt dây an toàn suốt clip | Chưa thắt dây |
| `11_passenger_in_frame.mp4` | Có người thứ hai trong khung; giây 5 **tài xế** nhắm mắt 2,5 giây | Vi giấc ngủ (đúng người) |
| `12_cover_camera.mp4` | Giây 5: lấy tay che kín camera 4 giây | Lỗi camera |

Nên quay thêm biến thể ban đêm hoặc khi đeo kính. Đặt tên khác đi (ví dụ `02_microsleep_night.mp4`), rồi tạo file nhãn tương ứng.

## 2. Thêm nhãn

File nhãn soạn sẵn nằm trong `templates/`. Clip nào đã quay xong thì copy file `.json` cùng tên ra thư mục này:

```
copy templates\02_microsleep.json .
```

Nếu thực tế hành vi không bắt đầu đúng giây 5, sửa `start_sec` trong file nhãn cho khớp với video.

Định dạng file nhãn:

```json
{
  "video": "02_microsleep.mp4",
  "description": "Giây 5: nhắm mắt 2,5 giây rồi mở",
  "expected_events": [{ "type": "MICROSLEEP", "start_sec": 5.0, "max_delay_sec": 3.0 }],
  "ignore_events": [],
  "fsm": {},
  "driver_roi": null,
  "pose_zeros": [0.0, 0.0],
  "stride": 1
}
```

- `start_sec`: thời điểm hành vi **bắt đầu**. Hệ thống được phép báo trong khoảng `[start_sec − 0,5; start_sec + max_delay_sec]`.
- `ignore_events`: các loại sự kiện không tính là báo giả trong clip này.
- `fsm`: ghi đè ngưỡng FSM, ví dụ `{"ear_threshold": 0.2}`.
- `driver_roi`: vùng ghế lái `[x1, y1, x2, y2]` (0..1), giống biến `DRIVER_ROI`.
- `pose_zeros`: góc gốc yaw/pitch sau hiệu chuẩn.
- `stride`: chỉ xử lý 1 trong N khung hình, để mô phỏng thiết bị chậm hơn.

Mọi sự kiện phát hiện được mà không khớp kỳ vọng nào (và không bị bỏ qua) đều tính là **báo giả**.

## 3. Chạy

```
cd backend
.venv\Scripts\python evals\run_eval.py                       # tất cả clip
.venv\Scripts\python evals\run_eval.py --clip 02_microsleep  # một clip
.venv\Scripts\python evals\run_eval.py --report evals\reports\latest.json
```

Hoặc chạy qua quality gate: `node .agents/skills/ai-automated-test-and-eval/scripts/run-ai-quality-gate.mjs --eval`. Bước này không gọi LLM nên không tốn tiền, chỉ tốn CPU.

Mục tiêu MVP (báo cáo, mục 6.3): **recall ≥ 90%**, **báo giả ≤ 1 lần/giờ**. Mã thoát:
- `0`: đạt.
- `1`: chưa đạt.
- `2`: nhãn sai hoặc thiếu video.
- `3`: không có clip nào, tức là **chưa kiểm chứng**.
