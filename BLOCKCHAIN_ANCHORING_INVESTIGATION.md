# Điều tra anchoring Amoy — 31/10/2026

Đã sửa backend, không deploy, không broadcast giao dịch thật, không UPDATE/DELETE dữ liệu Neon. Chẩn đoán PostgreSQL dùng `BEGIN READ ONLY` và `ROLLBACK`. Không cần migration: schema hiện có đủ signed transaction journal, nonce, deployment identity, lease và lịch sử.

Sự cố trong lần chạy chẩn đoán đầu: gọi `ethers.computeAddress` với key không có tiền tố `0x` đã phát sinh exception chứa giá trị key trong output công cụ. Script đã được sửa để chuẩn hóa đầu vào trong bộ nhớ và chặn exception bằng thông báo cố định. Không thay đổi key cấu hình. Cần coi key testnet này đã lộ và xử lý việc chuyển ví/key có kiểm soát sau khi xem xét các giao dịch pending; không phát lại chúng từ ví khác.

## Bằng chứng và giới hạn kết luận

- RPC xác nhận chain `0x13882` (80002). Contract có code; address, deployment ID, deployment block và executor khớp file deployment trong `../Blockchain/deployments`.
- `latestNonce = pendingNonce = 1`; cả sáu batch có nonce 1–6 trong DB đều SUBMITTED, `eth_getTransactionByHash = null`, receipt null tại thời điểm đọc. Hash trong DB khớp keccak256 của signed transaction đã lưu.
- Batch nonce 1: `80043b4a-a7b0-457e-817b-e106cfde2be2`, hash `0x480d9ae6275194db322b864e914841e3a2e2d41001ac3e64e0ee38834954ee39`, đã hết 3 lượt tự động. Nonce 2 cũng hết lượt. Các nonce tiếp theo có thể đã được RPC acknowledge nhưng không thể được mine trước nonce 1.
- Code cũ cấp `max(pendingNonce, lastSavedNonce + 1)`, kể cả khi RPC không nhìn thấy nonce trước đó. Đây là lỗi được xác nhận khiến hàng đợi tiếp tục tăng trong tình trạng mất giao dịch. Worker cũ cũng tiêu hao retry cho nonce tương lai dù nonce trước chưa được mine.
- Phí signed EIP-1559 khoảng 30–30,49 gwei, gas limit 122.422–122.435. Gas Station tại block 51.606.442 trả standard priority 25 gwei; RPC trả khoảng 30 gwei. Không có bằng chứng cần tăng phí hoặc gas limit. Ethers 6.17.0 `getFeeData()` có fallback priority 1 gwei nếu RPC không hỗ trợ priority-fee; đây là rủi ro dự phòng, không phải phí quan sát được trong các batch này.
- Không thể xác nhận vì sao nonce 1 ban đầu bị từ chối hoặc biến mất: lịch sử chỉ có PREPARED, không có đủ thông tin lỗi broadcast cũ. Không suy diễn rằng RPC acknowledge đồng nghĩa được lan truyền/mine. Logging mới phân biệt PREPARED, BROADCAST_ATTEMPT, ACKNOWLEDGED, receipt và lỗi lưu acknowledgement vào DB.

## Hành vi sau sửa

- Cấp nonce dưới wallet-wide PostgreSQL advisory transaction lock và row lock như trước. Chỉ cấp RPC pending nonce khi nó lớn hơn mọi durable nonce đã lưu; nếu thiếu lịch sử hoặc pending thấp hơn latest, chặn bằng conflict. Không tái sử dụng nonce có signed transaction cũ.
- Gas Station Amoy standard kết hợp RPC: priority lấy mức lớn hơn của hai nguồn; max fee tối thiểu `2 * baseFee + priority`, đồng thời tôn trọng station max fee. Chuyển gwei sang wei và làm tròn lên. Timeout station 5 giây, kiểm tra dữ liệu; fallback RPC priority và `gasPrice - baseFee`. EIP-1559 được chọn khi block có baseFee, kể cả baseFee bằng 0. Legacy chỉ dùng khi không có baseFee. Gas limit tiếp tục do RPC estimate; kiểm tra số dư theo chi phí tối đa trước khi ký.
- Durable SUBMITTED nghĩa là đã lưu giao dịch đã ký để phục hồi, chưa chứng minh RPC nhận. `broadcastAt` chỉ cập nhật sau acknowledgement. Lỗi lưu acknowledgement có mã riêng, không tạo lại transaction.
- Missing/timeout/RPC error không làm SUBMITTED thành FAILED. Timeout tính từ submittedAt, fallback createdAt cho batch cũ. Sau đủ missing checks, đối chiếu latest nonce: nonce cao hơn latest được giữ nguyên và không tiêu hao retry; nonce bằng latest mới đủ điều kiện rebroadcast cùng payload; nonce thấp hơn latest thì tìm replacement đã mine và kiểm tra đầy đủ receipt/root/executor/confirmations ở lượt sau.
- Receipt null tạm thời không hạ CONFIRMED hoặc xóa metadata. Có bằng chứng block không canonical hoặc giảm confirmation depth mới chạy nhánh reorg. Bounded replacement lookup không thấy giao dịch thì yêu cầu operator review, không tạo anchor khác.
- Retry tự động thực hiện tối đa `BLOCKCHAIN_MAX_REBROADCAST_ATTEMPTS` lượt ban đầu, sau đó tự phục hồi cùng signed payload tối đa một lần mỗi `BLOCKCHAIN_REBROADCAST_COOLDOWN_MS` (mặc định 15 phút). Giá trị max attempts bằng 0 tắt toàn bộ automatic rebroadcast. Counter tích lũy và thời điểm thử được lưu trước broadcast; restart không reset cooldown. Batch cũ hết lượt cũng được phục hồi, không cần admin. Admin retry vẫn là tùy chọn. Không fee bump hay tạo transaction khác.
- Giữ thuật toán Merkle SHA-256 và proof hiện tại. Repo hiện chỉ triển khai `INDIVIDUAL` với source/final PDF; `DEVELOPMENT_PROGRESS.md` ghi fixed/adaptive batching chưa triển khai. Không thể xác nhận một adaptive worker đang hoạt động trong source hiện tại.

## Kiểm tra thủ công trên Amoy

1. Build/restart backend với cấu hình hiện tại. Việc restart với reconciliation bật có thể rebroadcast giao dịch thật; chỉ thực hiện khi bạn sẵn sàng chạy kiểm tra Amoy.
2. Kiểm tra latest/pending nonce của ví qua RPC và receipt trên explorer; đối chiếu với các batch trong trang blockchain operations. Snapshot ở trên có thể thay đổi. Các script kiểm tra độc lập đã được dọn sau điều tra, không phải thành phần chạy của backend.
3. Nếu latest vẫn là 1, worker tự phục hồi batch `80043b4a-a7b0-457e-817b-e106cfde2be2` sau cooldown. Không cần đăng nhập ADMIN hay gọi endpoint. Theo dõi `ANCHOR_REBROADCAST_SCHEDULED` với mode `AUTOMATIC_RECOVERY`. Batch chưa đến cooldown giữ SUBMITTED và tiếp tục kiểm tra receipt.
4. Theo dõi ACKNOWLEDGED và receipt của hash nonce 1 trên RPC/Amoy Polygonscan. Đợi receipt thành công, event BatchAnchored đúng root/executor và đủ 3 confirmations. ACKNOWLEDGED chưa phải CONFIRMED. Nếu reply mất, dùng endpoint `.../:id/check` để đọc lại, không tạo anchor mới.
5. Sau khi nonce 1 được mine, worker tự phục hồi nonce 2 (`a1c668a4-6d07-4694-817b-a73847521645`) rồi các nonce 3–6 khi đến lượt. Mọi trường hợp replacement unknown phải kiểm tra lịch sử ví trước; không reset batch hoặc tạo giao dịch hủy tùy tiện.
6. Khi hết nonce bị chặn, thử một tài liệu mới; xác nhận hash trong DB, RPC và explorer trùng nhau, nonce liên tục và CONFIRMED sau 3 confirmations. Tắt/bật backend trong khi đang pending để kiểm tra journal phục hồi; không nhấn anchor lại cho cùng tài liệu.

## Validation

Unit test bổ sung cho nonce gap, nonce RPC không nhất quán, Gas Station/fallback/legacy/baseFee=0, missing, pending timeout, rebroadcast budget, manual retry, lease bị mất, reply broadcast bị mất, DB acknowledgement thất bại và receipt null sau restart. Test broadcast đều dùng mock.

Repo chưa khai báo `lint` trong package.json và không có cấu hình ESLint. `npm run lint` báo Missing script; dùng Prettier kiểm tra formatting và TypeScript kiểm tra kiểu, không coi đó là ESLint pass.

Kết quả cuối sau bổ sung automatic recovery: `npm run build` PASS; `npm run typecheck` PASS; `npm test -- --runInBand blockchain config/env.validation.spec.ts` PASS (10 suites, 177 tests). Prettier check các file sửa/thêm PASS. Script chẩn đoán cũng qua TypeScript check riêng. `git diff --check` PASS. Test mới bao gồm tự phục hồi batch hết lượt, cooldown qua restart, batch cũ không có last-attempt timestamp, không retry nonce tương lai và cấu hình tắt automatic rebroadcast.

## File thay đổi

- `src/blockchain/blockchain.service.ts`: phí, hash acknowledgement, receipt logging.
- `src/blockchain/anchor-submission.service.ts`: nonce gap, lịch sử, phân biệt RPC/DB acknowledgement và phân loại lỗi RPC an toàn.
- `src/blockchain/anchoring-reconciliation.service.ts`: missing/pending/reorg, retry budget, operator retry và lịch sử rebroadcast.
- `src/blockchain/anchor-operations.service.ts`: cho phép hiển thị thao tác retry thủ công khi hết budget tự động.
- `src/blockchain/anchor-operations.controller.ts`: mô tả API đúng hành vi retry thủ công.
- `src/blockchain/blockchain.service.spec.ts`.
- `src/blockchain/anchor-submission.service.spec.ts`.
- `src/blockchain/anchoring-reconciliation.service.spec.ts`.
- `src/blockchain/local-chain-instance.spec.ts`.
- `src/config/env.validation.ts`: cấu hình cooldown automatic recovery, mặc định 15 phút.
- `src/config/env.validation.spec.ts`: kiểm tra mặc định và giới hạn cooldown.
- `.env.example`: mô tả retry ban đầu và cooldown phục hồi tự động.
- `BLOCKCHAIN_ANCHORING_INVESTIGATION.md`: bằng chứng, giới hạn và hướng dẫn kiểm tra.

Tham khảo đơn vị/phương thức của Gas Station: https://docs.polygon.technology/tools/gas/polygon-gas-station/ . Dữ liệu fee nêu ở trên là snapshot endpoint Amoy trong phiên điều tra, không phải mức phí hardcode.
