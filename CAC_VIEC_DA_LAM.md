## 1. Tổng quan

Hệ thống hiện đã có luồng chính từ tạo hợp đồng, upload phiên bản, thiết lập người ký, ký bằng tài khoản hoặc guest OTP, tạo PDF hoàn chỉnh sau ký, ghi nhận blockchain, xác minh bằng QR và trích xuất thông tin hợp đồng bằng AI.

- Backend: NestJS, Prisma 7, Neon PostgreSQL, Cloudinary, Gemini và ethers.
- Frontend: React 19, TypeScript, Vite, Tailwind, TanStack Query và Axios.
- API prefix: `/api/v1`.

## 2. Backend đã hoàn thành

- Authentication: đăng ký + OTP, đăng nhập, access/refresh token, logout, đổi mật khẩu và session server-side.
- Users: hồ sơ cá nhân, avatar Cloudinary và quản trị role `USER | ADMIN`.
- Partner, Contract, Contract Version và Appendix CRUD có ownership/authorization.
- Upload Contract Version/Appendix từ server, kiểm tra PDF/PNG/JPEG, giới hạn kích thước và tính SHA-256 server-side.
- Thiết lập signer, guest invitation + OTP, registered/guest signing và đóng băng `signingVersionId` khi bắt đầu ký.
- Lưu signer evidence; tạo canonical final signed PDF sau khi ký hoàn tất và hash tài liệu hoàn chỉnh.
- Merkle proof có hướng; anchor source document + final artifact lên smart contract.
- Lưu `txHash` ngay sau broadcast, metadata network/deployment và background reconciliation đến `CONFIRMED | FAILED`.
- Xác minh stored hash/file upload; phát hành/rotate QR và public verification không cần đăng nhập.
- Gemini Contract Extraction cho Contract Version `DRAFT`: kiểm tra lại file/hash, structured JSON, cache theo version/hash, audit log và không tự sửa dữ liệu hợp đồng chính thức.

## 3. Frontend đã hoàn thành

- Authentication, refresh session, profile, đổi mật khẩu và admin user management.
- Giao diện quản lý Partner, Contract, Contract Version và Appendix.
- Upload file dạng multipart, hiển thị hash và trạng thái tài liệu.
- Quản lý signer, bắt đầu ký, registered signing và guest OTP/signing.
- Dashboard, tìm kiếm/lọc/phân trang, responsive mobile/desktop và các loading/error/empty state.
- Hashing utility cho PDF/PNG/JPEG.
- Blockchain anchor/verification, polling trạng thái transaction bất đồng bộ và hiển thị network/confirmation metadata.
- Phát hành QR, tải/copy link và trang public verification.
- AI extraction nằm tại trang chi tiết Contract Version:
  - Trích xuất hoặc refresh có xác nhận.
  - Runtime validation bằng Zod.
  - Hiển thị tổng quan, các bên, thời gian, giá trị, thanh toán, nghĩa vụ, điều khoản và cảnh báo.
  - Chỉ khôi phục kết quả khi source version/hash khớp.
  - Không tự áp dụng kết quả AI vào field chính thức.
