# TIẾN ĐỘ BLOCKCHAIN – HỆ THỐNG QUẢN LÝ HỢP ĐỒNG ĐIỆN TỬ

## 1. Mục tiêu Blockchain

Luồng chính hiện tại:

PDF / file hợp đồng
→ SHA-256 Hash
→ Leaf Hash
→ Gom nhiều hash thành Batch
→ Merkle Tree
→ Merkle Root
→ Ghi Merkle Root lên Blockchain

Blockchain chỉ lưu thông tin xác thực tối thiểu, không lưu file PDF.

---

## 2. Công nghệ đã chuẩn bị

- Solidity
- Hardhat 3
- Ethers.js
- NestJS
- Prisma
- PostgreSQL
- SHA-256
- Merkle Tree
- Hardhat local blockchain

---

## 3. Smart Contract

File:

`Blockchain/contracts/ContractRegistry.sol`

Smart Contract hiện tại:

- `Batch`
  - `merkleRoot`
  - `timestamp`
  - `executor`

- `batchCount`
  - Đếm số batch đã anchor.

- `batches`
  - Lưu thông tin từng batch.

Các hàm:

### `anchorBatch(bytes32 merkleRoot)`

Ghi Merkle Root lên Blockchain.

Đồng thời lưu:
- timestamp
- executor

### `getBatch(uint256 batchId)`

Lấy thông tin một batch.

### `getBatchCount()`

Lấy tổng số batch.

Event:

`BatchAnchored`

Dùng để ghi nhận sự kiện khi Merkle Root được anchor.

---

## 4. HashingService

Backend đã có:

`src/.../HashingService`

Chức năng:

### `hashBuffer(buffer)`

Tạo SHA-256 hash từ nội dung file.

Kết quả có dạng:

`0x + 64 ký tự hex`

Ví dụ:

`0xabcdef...`

### `assertSupportedDocument(buffer)`

Kiểm tra file có phải:
- PDF
- PNG
- JPEG

hay không.

Phần này hiện giữ nguyên.

---

## 5. MerkleService

File:

`src/blockchain/merkle/merkle.service.ts`

Chức năng hiện tại:

### `buildMerkleRoot(hashes)`

Nhận danh sách leaf hash.

Ví dụ:

```text
Hash A
Hash B
Hash C
Hash D
```

Tạo cây:

```text
          Root
         /    \
       HAB    HCD
      /  \    /  \
     A    B  C    D
```

Nếu số lượng hash là số lẻ thì hash cuối được dùng lại để ghép.

Hàm hiện tại trả:

- `merkleRoot`
- `items`
  - `leafHash`
  - `position`
  - `merkleProof`

### Lưu ý cho bước sau

Proof hiện tại mới lưu hash của node sibling, chưa lưu rõ sibling nằm bên `left` hay `right`.

Ví dụ hiện tại:

```json
[
  "hash1",
  "hash2"
]
```

Bước Verify sau này nên sửa thành dạng:

```json
[
  {
    "hash": "hash1",
    "position": "right"
  },
  {
    "hash": "hash2",
    "position": "left"
  }
]
```

Để có thể xác thực Merkle Proof chính xác.

---

## 6. Database – AnchorBatch

Prisma model:

```prisma
model AnchorBatch {
  id           String            @id @default(uuid()) @db.Uuid
  merkleRoot   String?           @map("merkle_root") @db.VarChar(66)
  txHash       String?           @unique @map("tx_hash") @db.VarChar(66)
  strategy     AnchoringStrategy
  status       AnchorStatus      @default(PENDING)
  itemCount    Int               @default(0) @map("item_count")
  gasUsed      BigInt?           @map("gas_used")
  blockNumber  BigInt?           @map("block_number")
  errorMessage String?           @map("error_message") @db.Text
  createdAt    DateTime          @default(now()) @map("created_at") @db.Timestamptz(6)
  submittedAt  DateTime?         @map("submitted_at") @db.Timestamptz(6)
  confirmedAt  DateTime?         @map("confirmed_at") @db.Timestamptz(6)
  items        AnchorItem[]

  @@index([strategy])
  @@index([status])
  @@map("anchor_batches")
}
```

Enum:

```prisma
enum AnchoringStrategy {
  INDIVIDUAL
  FIXED_BATCH
  ADAPTIVE_BATCH
}

enum AnchorStatus {
  PENDING
  SUBMITTED
  CONFIRMED
  FAILED
}
```

Ý nghĩa:

### `PENDING`

Batch được tạo trong DB nhưng chưa gửi Blockchain.

### `SUBMITTED`

Backend đã gửi transaction lên Blockchain.

### `CONFIRMED`

Transaction đã được Blockchain xác nhận.

### `FAILED`

Giao dịch Blockchain thất bại.

---

## 7. Database – AnchorItem

```prisma
model AnchorItem {
  id                String           @id @default(uuid()) @db.Uuid
  batchId           String           @map("batch_id") @db.Uuid
  contractVersionId String?          @map("contract_version_id") @db.Uuid
  appendixId        String?          @map("appendix_id") @db.Uuid
  leafHash          String           @map("leaf_hash") @db.VarChar(66)
  merkleProof       Json             @map("merkle_proof") @db.JsonB
  position          Int

  batch             AnchorBatch      @relation(fields: [batchId], references: [id], onDelete: Cascade)
  contractVersion   ContractVersion? @relation(fields: [contractVersionId], references: [id], onDelete: Restrict)
  appendix          Appendix?        @relation(fields: [appendixId], references: [id], onDelete: Restrict)

  @@index([batchId])
  @@index([contractVersionId])
  @@index([appendixId])
  @@map("anchor_items")
}
```

Database có constraint:

`anchor_items_exactly_one_target_check`

Nghĩa là một AnchorItem phải thuộc đúng một đối tượng:

- ContractVersion

hoặc

- Appendix

Không được để cả hai cùng null.

---

## 8. AnchoringService

File:

`src/blockchain/anchoring/anchoring.service.ts`

Chức năng:

### `createBatch(items)`

Luồng:

```text
Nhận các leafHash
        ↓
MerkleService
        ↓
Tạo Merkle Root + Proof
        ↓
Tạo AnchorBatch trong DB
        ↓
Tạo AnchorItem trong DB
        ↓
BlockchainService
        ↓
Gọi Smart Contract
        ↓
Cập nhật AnchorBatch
```

Status flow:

```text
PENDING
   ↓
SUBMITTED
   ↓
CONFIRMED
```

Nếu Blockchain lỗi:

```text
PENDING
   ↓
SUBMITTED
   ↓
FAILED
```

Khi thành công, DB lưu:

- `merkleRoot`
- `txHash`
- `blockNumber`
- `gasUsed`
- `submittedAt`
- `confirmedAt`

---

## 9. BlockchainService

File:

`src/blockchain/blockchain.service.ts`

Dùng:

- `ConfigService`
- `ethers.JsonRpcProvider`
- `ethers.Wallet`
- `ethers.Contract`

Không dùng trực tiếp `process.env`.

Lấy config:

```env
BLOCKCHAIN_RPC_URL=http://127.0.0.1:8545
BLOCKCHAIN_PRIVATE_KEY=...
CONTRACT_REGISTRY_ADDRESS=...
```

### `anchorBatch(merkleRoot)`

Backend:

```text
Merkle Root
    ↓
ethers.Contract
    ↓
ContractRegistry.anchorBatch()
    ↓
Blockchain transaction
    ↓
wait()
    ↓
txHash
blockNumber
gasUsed
```

---

## 10. BlockchainModule

Hiện tại đang gom các service Blockchain vào một module:

```text
BlockchainModule
│
├── BlockchainService
├── MerkleService
└── AnchoringService
```

`BlockchainModule` cũng import `DatabaseModule` để sử dụng `PrismaService`.

Các service được export để module khác có thể sử dụng khi cần.

---

## 11. API test hiện tại

Đã tạo endpoint:

```text
POST /api/v1/blockchain/anchor
```

Body:

```json
{
  "items": [
    {
      "leafHash": "0x..."
    }
  ]
}
```

Tuy nhiên với database hiện tại, mỗi item phải có:

`contractVersionId`

hoặc:

`appendixId`

vì database có constraint `anchor_items_exactly_one_target_check`.

Test bằng dữ liệu thật cần truyền UUID tương ứng.

---

## 12. Những lỗi đã gặp và đã xử lý

### Lỗi 1 – Cannot POST

```text
Cannot POST /api/v1/blockchain/anchor
```

Nguyên nhân:

`BlockchainController` chưa được đăng ký trong `BlockchainModule`.

Đã xử lý bằng:

```ts
controllers: [
  BlockchainController,
]
```

---

### Lỗi 2 – anchor_items_exactly_one_target_check

Nguyên nhân:

Test request không truyền:

- `contractVersionId`
- hoặc `appendixId`

Database từ chối vì AnchorItem không xác định được đối tượng mà hash thuộc về.

---

### Lỗi 3 – BigInt serialize

```text
TypeError: Do not know how to serialize a BigInt
```

Nguyên nhân:

Prisma trả:

```text
gasUsed: bigint
blockNumber: bigint
```

Express/NestJS không JSON serialize BigInt trực tiếp.

Đã xử lý bằng cách chuyển sang string khi trả response:

```ts
return {
  ...confirmedBatch,
  gasUsed: confirmedBatch.gasUsed?.toString(),
  blockNumber: confirmedBatch.blockNumber?.toString(),
};
```

Quan trọng:

Database và Blockchain transaction vẫn thành công. Lỗi chỉ xảy ra khi API trả JSON.

---

# TIẾN ĐỘ HIỆN TẠI

## Đã hoàn thành

- [x] Hardhat project
- [x] Solidity ContractRegistry
- [x] Deploy Smart Contract
- [x] HashingService
- [x] MerkleService cơ bản
- [x] AnchorBatch schema
- [x] AnchorItem schema
- [x] AnchoringService
- [x] BlockchainService
- [x] ConfigService cho Blockchain config
- [x] Kết nối NestJS → Ethers.js
- [x] Kết nối Ethers.js → Smart Contract
- [x] Ghi Merkle Root lên Blockchain
- [x] Lưu transaction info vào PostgreSQL
- [x] API test anchor chạy thành công

## Chưa làm

- [ ] Verify Merkle Proof
- [ ] Verify hợp đồng từ file upload
- [ ] Đọc Merkle Root từ Blockchain để đối chiếu
- [ ] Kết nối trực tiếp với ContractVersion
- [ ] Tự động lấy file hash từ HashingService
- [ ] Quy trình anchor khi tạo version hợp đồng
- [ ] Adaptive Batch
- [ ] Cơ chế batch theo điều kiện thời gian/số lượng
- [ ] Public verification bằng QR / verification code
- [ ] Frontend giao diện xác thực
- [ ] Deploy Blockchain lên testnet nếu cần

---

# BƯỚC TIẾP THEO DỰ KIẾN

Khi làm tiếp:

### 1. Sửa Merkle Proof

Thêm thông tin:

```text
left / right
```

### 2. Làm verify Merkle Proof

```text
leafHash + proof
        ↓
tính lại Root
        ↓
so sánh Root
```

### 3. Làm Blockchain verification

```text
DB AnchorItem
      ↓
Merkle Proof
      ↓
Merkle Root
      ↓
Blockchain getBatch()
      ↓
đối chiếu
```

### 4. Sau đó mới nối với ContractVersion thật.

## Trạng thái

**Đến thời điểm hiện tại: phần Anchor Batch cơ bản đã chạy end-to-end thành công.**

Lần sau tiếp tục từ:

`MerkleService → sửa MerkleProof → Verify`.
