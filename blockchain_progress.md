# TIẾN ĐỘ BLOCKCHAIN — HỆ THỐNG QUẢN LÝ HỢP ĐỒNG ĐIỆN TỬ

> Cập nhật: 2026-09-15. Tài liệu này mô tả đúng trạng thái hiện tại của cả
> `KLTN_25_Backend` và `KLTN-Blockchain`.

## 1. Mục tiêu và ranh giới

Blockchain chỉ dùng để chứng minh tính toàn vẹn của tài liệu:

```text
File bytes
  -> SHA-256 hash
  -> Merkle leaf
  -> Merkle root
  -> ContractRegistry.anchorBatch(root)
  -> transaction/event trên blockchain
```

Không lưu PDF, ảnh chữ ký, email, OTP hoặc dữ liệu cá nhân lên blockchain.
PostgreSQL lưu quan hệ giữa tài liệu, Merkle proof và transaction để backend có
thể kiểm tra lại toàn bộ chuỗi bằng chứng.

## 2. Trạng thái tổng quan

| Hạng mục                                      | Trạng thái         |
| --------------------------------------------- | ------------------ |
| Hardhat 3 project và Solidity contract        | Hoàn thành mức MVP |
| Deploy script local                           | Hoàn thành         |
| NestJS kết nối ethers và ContractRegistry     | Hoàn thành         |
| SHA-256 document hashing                      | Hoàn thành         |
| Directional Merkle proof                      | Hoàn thành         |
| Individual Contract Version anchoring         | Hoàn thành         |
| Individual Appendix anchoring                 | Hoàn thành         |
| Canonical final PDF hash/evidence anchoring   | Hoàn thành         |
| Stored/uploaded-file verification             | Hoàn thành         |
| Public verification code và QR                | Hoàn thành         |
| Transaction monitor/reconciliation            | Hoàn thành mức MVP |
| Fixed Batch                                   | Chưa làm           |
| Adaptive Batch                                | Chưa làm           |
| Polygon Amoy deployment                       | Chưa làm           |
| Smart-contract access control/security review | Chưa làm           |
| Production deployment/monitoring              | Chưa làm           |

## 3. Smart contract hiện tại

Repo: `../KLTN-Blockchain`

File chính: `contracts/ContractRegistry.sol`.

Contract hiện có:

- `Batch { merkleRoot, timestamp, executor }`.
- Bộ đếm `batchCount`.
- Mapping `batchId -> Batch`.
- `anchorBatch(bytes32 merkleRoot)` để ghi root khác zero.
- `getBatch(uint256 batchId)` để đọc dữ liệu đã anchor.
- `getBatchCount()` để đọc tổng số batch.
- Event `BatchAnchored(batchId, merkleRoot, timestamp, executor)`.

Backend đang dùng đúng ba phần ABI trên để gửi transaction, parse event và đối
chiếu dữ liệu từ `getBatch()`.

### Giới hạn smart contract hiện tại

- `anchorBatch()` đang mở cho mọi địa chỉ; chưa có owner/role dành riêng cho backend anchor wallet.
- Chưa có quyết định và kiểm thử rõ ràng về duplicate Merkle root.
- Test mới có hai happy-path cơ bản.
- `npm test` trong repo blockchain vẫn là script placeholder luôn trả lỗi.
- Ignition module vẫn là mẫu `Counter` và không khớp `ContractRegistry`.
- Hardhat config có local simulated networks và Sepolia, chưa có Polygon Amoy.
- Chưa có `.env.example`, README vận hành, deployment manifest hoặc registry address theo network.
- Chưa có quy trình export ABI/address có version sang backend.

## 4. Backend blockchain đã hoàn thành

### Hashing

- Kiểm tra magic bytes cho PDF, PNG và JPEG.
- Giới hạn multipart document 20 MiB.
- Tạo SHA-256 canonical dạng `0x` + 64 ký tự hex thường.

### Merkle proof

- Giữ thuật toán SHA-256 hex-concatenation v1.
- Proof lưu từng bước `{ hash, position: "left" | "right" }`.
- Propagate proof qua mọi tầng của cây.
- Duplicate node cuối khi một tầng có số node lẻ.
- Có `verifyProof()` và test cho cây 1/3/4/5 leaf, dữ liệu sai và vector tương thích v1.
- Migration `20260912020000_directional_merkle_proofs` đã chuyển proof cũ đủ điều kiện.

### Đóng băng version ký

- Owner phải chọn `versionId` khi bắt đầu ký Contract.
- Backend xác minh version thuộc đúng Contract và owner.
- `contracts.signing_version_id` được ghi atomically khi chuyển sang `PENDING_SIGNATURE`.
- Không thể thay version sau khi mở ký.
- Chỉ frozen version được phép anchor/xác thực như tài liệu ký của Contract.

### Individual anchoring

- `POST /api/v1/blockchain/anchor` nhận `contractId`, không nhận hash/version từ client.
- Backend lấy hash từ frozen `ContractVersion` trong PostgreSQL.
- `POST /api/v1/blockchain/anchor/appendix` nhận `appendixId` và lấy hash từ PostgreSQL.
- Chỉ tài liệu đã ký hoặc ở lifecycle hợp lệ mới được anchor.
- Có kiểm tra ownership và ngăn pending/submitted/confirmed anchor trùng.
- Mỗi batch mới gồm hai leaf: hash tài liệu nguồn đã đóng băng và hash canonical final signed PDF.
- Tạo `AnchorBatch`, hai `AnchorItem`, root và proof trong serializable transaction.
- Broadcast xong sẽ lưu ngay tx hash cùng network/deployment metadata và trả HTTP `202 SUBMITTED`, không giữ request chờ mined receipt.
- Worker nền dùng claim lease, confirmation depth và exponential backoff để chuyển `SUBMITTED -> CONFIRMED/FAILED`.
- Owner theo dõi bằng `GET /api/v1/blockchain/anchors/:id`; frontend tự poll đến trạng thái cuối.

### Verification

Contract Version:

- `GET /api/v1/blockchain/verify/contract-version/:id`.
- `POST /api/v1/blockchain/verify/contract-version/:id/file`.

Appendix:

- `GET /api/v1/blockchain/verify/appendix/:id`.
- `POST /api/v1/blockchain/verify/appendix/:id/file`.

Canonical final signed artifact:

- `GET /api/v1/blockchain/verify/final-artifact/:id`.
- `POST /api/v1/blockchain/verify/final-artifact/:id/file`.

Mỗi kết quả tách riêng các kiểm tra:

- Uploaded bytes khớp hash tài liệu.
- Database document hash khớp AnchorItem leaf.
- Directional Merkle proof hợp lệ.
- Transaction receipt đã confirmed.
- Event root và `ContractRegistry.getBatch()` khớp database root.

Integrity mismatch trả `verified: false`; RPC unavailable được báo là lỗi dịch vụ,
không kết luận nhầm tài liệu giả.

### Public verification và QR

- Owner có thể issue/rotate verification code cho frozen Contract Version hoặc Appendix đã anchor.
- Chỉ hash SHA-256 của opaque code được lưu trong PostgreSQL.
- `GET /api/v1/public/verification/:code` kiểm tra công khai không cần đăng nhập.
- `POST /api/v1/public/verification/:code/file` hash file upload và kiểm tra công khai.
- Response không lộ internal UUID, signer, account hoặc file URL.
- Frontend đã có `/verify/:code`, sinh QR cục bộ và giao diện năm integrity checks.

## 5. Database blockchain hiện tại

`AnchorBatch` lưu:

- Merkle root, transaction hash, strategy và status.
- Network key, chain ID, registry/deployment/executor address, wallet nonce và on-chain batch ID.
- Required/observed confirmations, block hash/number, gas, failure code và error message.
- Broadcast/check/retry/lease metadata cùng created/submitted/confirmed timestamps.

`AnchorItem` lưu:

- Đúng một target: `contractVersionId`, `appendixId` hoặc `finalArtifactId`.
- Leaf hash, directional Merkle proof và vị trí leaf.

`SigningEvidence` và `FinalSignedArtifact` lưu:

- Hash tài liệu nguồn, hash ảnh chữ ký, phương thức xác thực, consent/signing time và request context của từng signer.
- Final PDF URL/public ID, source hash, deterministic evidence hash, final file hash và format version.

`PublicVerification` lưu:

- Hash của verification code.
- Đúng một target Contract Version hoặc Appendix.
- Người phát hành và thời gian tạo/cập nhật.

## 6. Kiểm chứng hiện tại

Backend tại mốc 2026-09-15:

- Prisma schema/client và mười hai migrations đã được ghi nhận là current trên Neon.
- Strict TypeScript typecheck: đạt.
- Unit test: 19 suites, 102 tests đạt.
- Runtime smoke đã xác nhận API startup, PostgreSQL connection, worker reconciliation, anchor-status route và health endpoint.
- `POSTMAN_STAGE_6_2.postman_collection.json` bao phủ `202 SUBMITTED`, poll trạng thái rồi verification.

Repo blockchain hiện có test source cho hai happy-path, nhưng package script và bộ test
chưa đủ để được xem là quality gate production.

## 7. Vấn đề cần giải quyết trước production

### 7.1 Canonical final signed artifact — đã hoàn thành mức backend MVP

- Chữ ký cuối kích hoạt sinh `SIGNED_PDF_V1`; owner có endpoint idempotent để retry.
- Backend kiểm tra lại bytes/hash tài liệu nguồn và từng ảnh chữ ký trước khi sinh PDF.
- PDF chứa trang nguồn, signing summary, các trang chữ ký và evidence manifest ổn định.
- `SigningEvidence` lưu document/signature hash, authorization, consent/signing time và audit context.
- Final artifact được hash server-side và batch anchor chứa riêng cả source leaf lẫn final-artifact leaf.
- Có endpoint xác thực hash đã lưu và file final do người dùng upload.

Còn thiếu cho production: private/signed delivery, durable finalization retry worker và
E2E acceptance với Cloudinary/blockchain thật.

### 7.2 Durable transaction lifecycle — hoàn thành mức backend MVP

Luồng hiện tại:

```text
Reserve batch
  -> broadcast
  -> persist txHash + SUBMITTED immediately
  -> background receipt/finality monitor
  -> CONFIRMED or FAILED
```

Monitor phải xử lý timeout, restart, replacement transaction, reorg, idempotent retry
và nonce coordination cho backend wallet.

Đã làm: lưu ngay tx hash sau broadcast, retry ghi database không rebroadcast, monitor nền,
claim lease, restart recovery, RPC retry/backoff, confirmation depth, kiểm tra revert/event/storage,
và `NonceManager` trong một process.

Còn thiếu mức production nhiều instance: durable raw-transaction/outbox cho trường hợp database
mất kết nối ngay sau broadcast, distributed nonce allocator, dropped/replaced transaction policy
và audit lại block hash sau khi đã confirmed để phát hiện reorg sâu.

### 7.3 Historical network identity — hoàn thành cho một RPC đang cấu hình

Mỗi AnchorBatch đã lưu:

- `chainId` và network name.
- `contractAddress` và contract deployment/version.
- On-chain `batchId`.
- Required confirmation depth.

Khi redeploy ContractRegistry trên cùng chain, verification dùng registry address lịch sử đã lưu.
Để chạy nhiều chain đồng thời, backend vẫn cần provider registry theo `chainId`/deployment thay vì
chỉ một `BLOCKCHAIN_RPC_URL`.

## 8. Roadmap KLTN-Blockchain

### B1 — Làm sạch và kiểm thử repo

- [ ] Sửa `npm test` để chạy Hardhat tests.
- [ ] Thay Ignition `Counter` module bằng `ContractRegistry` module.
- [ ] Thêm README, `.env.example`, compile/typecheck/test/deploy scripts.
- [ ] Test zero root, invalid batch, event fields, timestamp, batch count và nhiều account.

### B2 — Quyền ghi và idempotency

- [ ] Quyết định registry công khai hay chỉ backend wallet được anchor.
- [ ] Nếu là hệ thống-managed registry, dùng `Ownable2Step` hoặc `AccessControl` với `ANCHORER_ROLE`.
- [ ] Thêm test unauthorized access và chuyển quyền an toàn.
- [ ] Quyết định duplicate-root policy; ưu tiên chống gửi lại do retry nhưng vẫn cho phép versioned deployments.

### B3 — Polygon Amoy

- [ ] Thêm Amoy network config bằng config variables, không commit private key.
- [ ] Deploy production optimizer profile.
- [ ] Verify source trên explorer.
- [ ] Lưu deployment manifest gồm chain ID, address, deploy tx, block, compiler, optimizer và git commit.
- [ ] Export ABI/address manifest sang backend thay cho ABI viết tay không version.
- [ ] Chạy smoke anchor/getBatch/event từ backend với test wallet có test token.

### B4 — Security và gas review

- [ ] Chạy static analysis và review access control, event/storage consistency, revert cases.
- [ ] Thêm fuzz/property tests cho invariant batch count và dữ liệu batch bất biến.
- [ ] Benchmark gas cho individual, fixed batch và adaptive batch roots.
- [ ] Đưa compile, test, typecheck và security checks vào CI.

## 9. Roadmap backend blockchain

Thứ tự dự kiến:

1. [Hoàn thành 2026-09-14] Tách Cloudinary raw/image đúng loại, lưu `filePublicId`, và chuyển Appendix sang multipart upload/hash server-side.
2. [Hoàn thành 2026-09-15] Canonical final signed PDF, signer evidence, final hash và dual-leaf anchoring.
3. [Hoàn thành 2026-09-15] Tách broadcast khỏi confirmation; thêm monitor/reconciliation và network metadata.
4. Hoàn thiện/deploy ContractRegistry lên Polygon Amoy.
5. Implement Fixed Batch qua strategy interface.
6. Thu thập queue latency, gas, throughput và failure metrics.
7. Implement Adaptive Batch sau khi Fixed Batch ổn định.
8. Thêm rate limiting, caching và observability cho anchor/public verification.

Fixed/Adaptive Batch chủ yếu thuộc backend. Smart contract chỉ nhận một Merkle root và
không cần biết root chứa một hay nhiều tài liệu.

## 10. Review gate tiếp theo

Không bắt đầu Adaptive Batch hoặc AI trước khi hoàn thành:

1. [x] Cloudinary/document storage tách đúng loại file.
2. [x] Appendix upload/hash server-side.
3. [x] Thiết kế canonical final signed artifact.
4. [x] Durable transaction submission và reconciliation mức backend MVP.
5. [ ] Hardhat repo cleanup, test hardening và access-control decision.

## 11. Storage hardening đã hoàn thành — 2026-09-14

- Contract Version và Appendix upload vào Cloudinary dưới dạng `raw`, không còn đi qua crop/face transformation dành cho avatar.
- Signature tiếp tục là `image` nhưng không bị avatar transformation; upload lỗi sau bước lưu trữ được bù bằng best-effort delete.
- Appendix create/update nhận multipart file, backend kiểm tra nội dung PDF/PNG/JPEG, giới hạn 20 MiB và tự tính SHA-256 canonical.
- `filePublicId` được lưu cho Contract Version/Appendix mới để xoá đúng Cloudinary resource khi rollback, thay file hoặc xoá Appendix.
- Migration `20260914010000_document_storage_hardening` đã áp dụng thành công trên Neon; tổng cộng 10 migrations.
- Backend đạt typecheck, build và 16 suites/83 tests. Frontend đã đồng bộ multipart và đạt lint, typecheck, build, 48 files/147 tests.
- Storage vẫn dùng public secure URL; private/signed delivery, malware scanning, retention và reconciliation khi delete Cloudinary thất bại vẫn là việc production tiếp theo.

## 12. Reliable blockchain operations đã hoàn thành — 2026-09-15

- Migration `20260915020000_reliable_anchor_reconciliation` bổ sung identity của network/deployment, nonce, receipt/finality, lỗi và lease/retry metadata; đã áp dụng trên Neon, tổng cộng 12 migrations.
- `broadcastAnchorBatch()` chỉ broadcast và trả tx hash/nonce; không còn gọi `tx.wait()` trong request HTTP.
- Backend retry bước lưu kết quả broadcast tối đa ba lần và không phát lại transaction.
- `AnchoringReconciliationService` chạy nền theo interval, claim batch bằng token/lease và retry theo exponential backoff.
- Batch chỉ `CONFIRMED` sau đủ confirmation và khi event, Merkle root, executor cùng `getBatch()` đều khớp; revert hoặc integrity mismatch chuyển `FAILED`.
- API owner `GET /api/v1/blockchain/anchors/:id`, frontend polling và Postman Stage 6.2 đã đồng bộ với trạng thái bất đồng bộ.
- Backend đạt typecheck/build và 19 suites/102 tests; frontend đạt lint/typecheck và 49 files/148 tests.
- Bước review kế tiếp là acceptance trên Polygon Amoy với wallet có test token, sau đó làm sạch/deploy repo `KLTN-Blockchain` và quyết định access control.
