# Triển khai dự phòng backend lên AWS EC2

Render vẫn là bản chính. Máy EC2 này chỉ **bật vào ngày báo cáo** (hoặc khi cần thử), còn lại để **Stopped** cho rẻ.

| Thành phần | Cấu hình |
|---|---|
| Region | Asia Pacific (Singapore) `ap-southeast-1` (cùng vùng với Neon) |
| Instance | `t3.micro` (2 vCPU, 1 GiB RAM) + 2 GB swap do script tạo |
| Ổ đĩa | gp3, 16 GiB |
| Hệ điều hành | Ubuntu Server 24.04 LTS (x86) |
| Phần mềm | Node.js 22, Caddy (HTTPS tự động), systemd |
| Địa chỉ | `https://<ip-dạng-gạch>.sslip.io/api/v1` (không cần mua tên miền) |

Chi phí ước tính (Singapore, kiểm tra lại trên trang giá AWS): máy chạy khoảng $0.013/giờ; ổ đĩa 16 GB khoảng $1.5/tháng **kể cả khi tắt**; Elastic IP $0.005/giờ **kể cả khi tắt**, nên chỉ giữ quanh ngày báo cáo.

Các tệp trong thư mục này:

| Tệp | Dùng để |
|---|---|
| `setup.sh` | Cài đặt một lần trên máy mới |
| `deploy.sh` | Cập nhật code, build, khởi động lại, cấu hình HTTPS (gọi bằng lệnh `kltn-deploy`) |
| `kltn-backend.service` | Dịch vụ systemd chạy backend |
| `backend.env.example` | Mẫu file `.env` cho máy EC2 |

---

## 1. Chuẩn bị trên máy bạn

1. Commit và push thư mục `deploy/ec2` (và các thay đổi `TRUST_PROXY`) lên nhánh `main`. Máy EC2 sẽ kéo code từ GitHub.
2. Tạo file `.env` cho EC2 **bên ngoài thư mục repo**, ví dụ `D:\kltn-ec2.env`:
   - Mở `deploy/ec2/backend.env.example`, chép nội dung sang `D:\kltn-ec2.env`.
   - Điền các giá trị ghi "Render" bằng **đúng** giá trị trong Render > kltn-backend > Environment (đặc biệt `SIGNING_KEYSTORE_SECRET`, `CA_DEMO_KEY_PASSPHRASE`, `JWT_*`, `BLOCKCHAIN_PRIVATE_KEY`; sai là không ký hay đăng nhập được).
   - Thêm cả các biến khác bạn đã đặt trên Render (nếu có).
3. Thư mục PKI: dùng **đúng các tệp đang nằm trong Secret Files của Render** (`root-ca.crt`, `root-ca.key.enc.pem`, `tsa.crt`, `tsa.key.enc.pem`), thường chính là `D:\KLTN_25\KLTN_25_Backend\pki`.

## 2. Tạo máy EC2

AWS Console, chọn region **Singapore** ở góc trên bên phải, vào **EC2 > Launch instance**:

1. **Name:** `kltn-backend`
2. **AMI:** Ubuntu Server 24.04 LTS, kiến trúc **64-bit (x86)**
3. **Instance type:** `t3.micro`
4. **Key pair:** Create new key pair, tên `kltn-ec2`, kiểu RSA hoặc ED25519, định dạng **.pem**, rồi tải về (ví dụ `D:\keys\kltn-ec2.pem`). Không đưa file này vào repo.
5. **Network settings:**
   - Allow SSH traffic from: **My IP**
   - Tick **Allow HTTPS traffic from the internet**
   - Tick **Allow HTTP traffic from the internet** (Caddy cần cổng 80 để lấy chứng chỉ)
   - Không mở cổng 3000.
6. **Configure storage:** `16` GiB, `gp3`
7. **Launch instance**, rồi ghi lại **Public IPv4 address**.

## 3. Kết nối SSH (PowerShell trên Windows)

Lần đầu, giới hạn quyền file .pem (nếu không, ssh báo "UNPROTECTED PRIVATE KEY FILE"):

```powershell
icacls D:\keys\kltn-ec2.pem /inheritance:r
icacls D:\keys\kltn-ec2.pem /grant:r "$($env:USERNAME):(R)"
```

Kết nối (thay `<IP>`):

```powershell
ssh -i D:\keys\kltn-ec2.pem ubuntu@<IP>
```

## 4. Cài đặt một lần

Từ PowerShell trên máy bạn, chép script lên máy chủ:

```powershell
scp -i D:\keys\kltn-ec2.pem D:\KLTN_25\KLTN_25_Backend\deploy\ec2\setup.sh ubuntu@<IP>:~/
```

Trong phiên SSH:

```bash
bash ~/setup.sh
```

Giữa chừng script in ra một **khóa công khai** (`ssh-ed25519 ...`). Thêm khóa đó vào GitHub: repo **KLTN_Backend > Settings > Deploy keys > Add deploy key**, Title `kltn-ec2`, **không** tick *Allow write access*. Quay lại SSH và nhấn Enter: script clone code, cài dịch vụ `kltn-backend` và lệnh `kltn-deploy`.

## 5. Chép `.env` và PKI lên máy chủ

Từ PowerShell trên máy bạn:

```powershell
scp -i D:\keys\kltn-ec2.pem D:\kltn-ec2.env ubuntu@<IP>:/opt/kltn/backend/.env
scp -i D:\keys\kltn-ec2.pem -r D:\KLTN_25\KLTN_25_Backend\pki ubuntu@<IP>:/opt/kltn/backend/
```

## 6. Deploy

Trong phiên SSH:

```bash
kltn-deploy
```

Script kéo code, `npm ci`, build, `prisma migrate deploy`, khởi động lại backend, cấu hình Caddy và in ra:

```
Backend đang chạy tại:  https://13-229-xx-xx.sslip.io/api/v1
Đặt trên Vercel (frontend) rồi Redeploy:
  VITE_API_BASE_URL=https://13-229-xx-xx.sslip.io/api/v1
```

Lần đầu mất vài phút (`npm ci` và build trên máy 1 GB).

## 7. Kiểm tra

1. Trình duyệt: `https://<địa-chỉ>/api/v1/health` trả `{"status":"ok",...}`.
2. `https://<địa-chỉ>/api/v1/health/client-ip`: `ip` phải là IP của bạn (so với https://checkip.amazonaws.com).
3. **Gemini từ AWS** (lý do chính để dùng EC2). Trong phiên SSH:

   ```bash
   read -s GEMINI_API_KEY   # dán key rồi Enter (không hiện ra màn hình)
   curl -s "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent" \
     -H "x-goog-api-key: $GEMINI_API_KEY" -H "Content-Type: application/json" \
     -d '{"contents":[{"parts":[{"text":"Xin chào"}]}]}'
   ```

   Có `"candidates"` là AI chạy được. Nếu vẫn `User location is not supported`, AWS Singapore cũng bị chặn: các chức năng khác vẫn chạy, riêng AI thì không.

## 8. Ngày báo cáo

**1–2 ngày trước** (để địa chỉ không đổi giữa lúc thử và lúc báo cáo):

1. EC2 > **Elastic IPs > Allocate Elastic IP address > Allocate**, rồi **Actions > Associate** vào máy `kltn-backend`.
2. Bật máy (**Instance state > Start**), SSH vào bằng Elastic IP, chạy `kltn-deploy` (lấy code mới và cập nhật địa chỉ HTTPS theo IP mới).
3. Vercel > project frontend > **Settings > Environment Variables**: đổi `VITE_API_BASE_URL` sang địa chỉ script in ra, rồi **Deployments > Redeploy**.
4. Thử đăng nhập, ký, xác minh, AI trên trang web.

Muốn quay về Render: đặt lại `VITE_API_BASE_URL=https://kltn-backend-bzlr.onrender.com/api/v1` rồi Redeploy.

**Sau báo cáo:**

1. Đổi `VITE_API_BASE_URL` về Render, Redeploy.
2. **Instance state > Stop** (không chọn *Terminate*, vì Terminate xóa luôn máy và ổ đĩa).
3. **Elastic IPs > Actions > Disassociate**, rồi **Release** để không bị tính phí giữ IP.

Backend và Caddy tự chạy mỗi khi máy được bật. Chỉ khi IP công khai thay đổi (không dùng Elastic IP) mới cần chạy:

```bash
kltn-deploy --domain-only
```

rồi cập nhật lại `VITE_API_BASE_URL` trên Vercel.

## 9. Xử lý sự cố

| Hiện tượng | Lệnh xem / cách xử lý |
|---|---|
| Backend không chạy | `sudo journalctl -u kltn-backend -n 100 --no-pager` (thường do thiếu hoặc sai biến trong `.env`) |
| Không vào được HTTPS | `sudo journalctl -u caddy -n 50 --no-pager`; kiểm tra security group mở cổng 80 và 443 cho mọi địa chỉ |
| Caddy không lấy được chứng chỉ | Thử lại sau vài phút (Caddy tự thử Let's Encrypt rồi ZeroSSL), hoặc dùng tên miền riêng: tạo bản ghi A trỏ về IP rồi chạy `DOMAIN=api.ten-mien.com kltn-deploy --domain-only` |
| Web báo lỗi CORS | `CORS_ORIGINS` trong `.env` phải có domain Vercel; sửa `.env` rồi `sudo systemctl restart kltn-backend` |
| Hết RAM khi build | Kiểm tra swap: `free -h` (phải có dòng Swap 2.0G) |
| Xem backend đang chạy bản nào | `git -C /opt/kltn/backend log -1 --oneline` |

Render và EC2 dùng chung cơ sở dữ liệu. Chạy cùng lúc vẫn an toàn vì các tác vụ nền khóa bản ghi trước khi xử lý; khi frontend chuyển sang EC2, bản trên Render không còn ai gọi và tự ngủ.
