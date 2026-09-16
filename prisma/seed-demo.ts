import 'dotenv/config';
import { createHash } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { v2 as cloudinary, type UploadApiResponse } from 'cloudinary';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ContractStatus } from '../src/generated/prisma/enums.js';

interface DemoContract {
  code: string;
  title: string;
  legacyTitle: string;
  partner: {
    name: string;
    legacyName: string;
    email: string;
    phone: string;
    address: string;
  };
  effectiveDate: string;
  expiryDate: string;
  clauses: Array<[string, string]>;
}

const minhPhat = {
  name: 'Công ty Cổ phần Minh Phát Digital',
  legacyName: 'Cong ty Co phan Minh Phat Digital',
  email: 'phapche@minhphat-demo.vn',
  phone: '028 7300 2026',
  address: '123 Nguyen Hue, Phuong Sai Gon, Thanh pho Ho Chi Minh',
};

const demoContracts: DemoContract[] = [
  {
    code: 'DEMO-SW-2026-001',
    title: 'Hợp đồng triển khai hệ thống quản lý bán hàng',
    legacyTitle: 'Hop dong trien khai he thong quan ly ban hang',
    partner: minhPhat,
    effectiveDate: '2026-09-20',
    expiryDate: '2027-09-19',
    clauses: [
      [
        'Parties',
        'Party A: KLTN Technology Joint Stock Company, tax code 0319990001, represented by Nguyen Minh Duc, Director. Party B: Minh Phat Digital Joint Stock Company, tax code 0318881002, represented by Tran Thu Ha, General Director.',
      ],
      [
        'Scope and term',
        'Party A shall analyze, configure, deploy and train users for a cloud sales management system from 2026-09-20 through 2027-09-19. Acceptance includes inventory, sales orders, dashboards and administrator training for 30 users.',
      ],
      [
        'Value and payment',
        'Total value is 480,000,000 VND excluding VAT. Party B pays 30 percent within 10 business days after signing, 40 percent after user acceptance testing, and 30 percent within 15 business days after final acceptance.',
      ],
      [
        'Obligations',
        'Party A shall protect Party B data, deliver agreed milestones and remedy severity-one defects within 8 business hours. Party B shall provide accurate requirements, appoint a project owner and pay on schedule.',
      ],
      [
        'Termination and law',
        'Either party may terminate when a material breach remains uncured for 30 days after written notice. Vietnamese law governs. Disputes are resolved by negotiation, then the competent court in Ho Chi Minh City.',
      ],
    ],
  },
  {
    code: 'DEMO-NDA-2026-002',
    title: 'Thỏa thuận bảo mật thông tin song phương',
    legacyTitle: 'Thoa thuan bao mat thong tin song phuong',
    partner: {
      name: 'Công ty TNHH Thương mại An Khang',
      legacyName: 'Cong ty TNHH Thuong mai An Khang',
      email: 'legal@ankhang-demo.vn',
      phone: '024 7108 6868',
      address: '88 Tran Duy Hung, Phuong Yen Hoa, Thanh pho Ha Noi',
    },
    effectiveDate: '2026-10-01',
    expiryDate: '2029-09-30',
    clauses: [
      [
        'Purpose',
        'KLTN Technology Joint Stock Company and An Khang Trading Company Limited intend to evaluate a strategic software distribution partnership.',
      ],
      [
        'Confidential information',
        'Protected information includes product roadmaps, source code, customer lists, pricing, forecasts and technical architecture. Public, independently developed or lawfully received information is excluded.',
      ],
      [
        'Protection obligations',
        'Each receiving party shall use reasonable care, restrict access to personnel with a need to know and use information only for the stated purpose. Legally compelled disclosure requires prompt notice when permitted.',
      ],
      [
        'Duration and return',
        'This agreement runs from 2026-10-01 through 2029-09-30. Confidentiality survives for three years after termination. Material must be returned or securely destroyed within 15 days after written request.',
      ],
      [
        'Governing law',
        'Vietnamese law governs. This agreement creates no obligation to enter a transaction and transfers no intellectual property ownership.',
      ],
    ],
  },
  {
    code: 'DEMO-MA-2026-003',
    title: 'Hợp đồng bảo trì và hỗ trợ phần mềm',
    legacyTitle: 'Hop dong bao tri va ho tro phan mem',
    partner: minhPhat,
    effectiveDate: '2027-09-20',
    expiryDate: '2028-09-19',
    clauses: [
      [
        'Service',
        'Party A provides corrective maintenance, security updates, monitoring and business-hours support for the sales management system. A 24-hour hotline covers severity-one incidents.',
      ],
      [
        'Service levels',
        'Severity one response is 30 minutes with a 4-hour workaround. Severity two response is 2 business hours. Monthly availability target is 99.5 percent excluding announced maintenance windows.',
      ],
      [
        'Fees and payment',
        'Annual fee is 180,000,000 VND excluding VAT. Party B pays four quarterly installments of 45,000,000 VND within 10 days after a valid invoice.',
      ],
      [
        'Responsibilities',
        'Party A maintains incident records and provides monthly service reports. Party B maintains supported browsers, secure remote access and authorized support contacts.',
      ],
      [
        'Termination',
        'Either party may terminate for an uncured material breach after 20 days written notice. Party B may terminate for convenience with 45 days notice and payment for delivered services.',
      ],
    ],
  },
];

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} must be set before running demo:seed.`);
  return value;
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) line = next;
    else {
      if (line) lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

async function createPdf(definition: DemoContract): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const width = 595.28;
  const height = 841.89;
  const margin = 56;
  let page: PDFPage;
  let y: number;

  const addPage = () => {
    page = pdf.addPage([width, height]);
    y = height - margin;
    page.drawText('E-CONTRACT DEMONSTRATION DOCUMENT', {
      x: margin,
      y,
      size: 9,
      font: bold,
      color: rgb(0.15, 0.32, 0.55),
    });
    y -= 28;
  };
  const draw = (text: string, font: PDFFont, size: number, gap: number) => {
    const lines = wrap(text, font, size, width - margin * 2);
    if (y - lines.length * (size + 4) - gap < margin) addPage();
    for (const line of lines) {
      page.drawText(line, {
        x: margin,
        y,
        size,
        font,
        color: rgb(0.12, 0.15, 0.2),
      });
      y -= size + 4;
    }
    y -= gap;
  };

  addPage();
  draw('DEMO CONTRACT DOCUMENT', bold, 17, 8);
  draw(`Contract number: ${definition.code}`, bold, 11, 4);
  draw('Signing date: 2026-09-16', regular, 10, 20);
  definition.clauses.forEach(([heading, body], index) => {
    draw(`${index + 1}. ${heading}`, bold, 12, 6);
    draw(body, regular, 10, 10);
  });
  draw('Signatures', bold, 12, 8);
  draw('PARTY A: ____________________        PARTY B: ____________________', regular, 10, 0);
  pdf.getPages().forEach((currentPage, index, pages) => {
    currentPage.drawText(`Demo only - Page ${index + 1} of ${pages.length}`, {
      x: margin,
      y: 28,
      size: 8,
      font: regular,
      color: rgb(0.4, 0.45, 0.5),
    });
  });
  return Buffer.from(await pdf.save());
}

function uploadPdf(buffer: Buffer, fileName: string): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'KLTN/contracts',
        resource_type: 'raw',
        use_filename: true,
        unique_filename: true,
        filename_override: fileName,
      },
      (error, result) =>
        error || !result
          ? reject(error ?? new Error('Cloudinary returned no result.'))
          : resolve(result),
    );
    stream.end(buffer);
  });
}

async function seedDemo(): Promise<void> {
  const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DIRECT_URL or DATABASE_URL must be set.');
  cloudinary.config({
    cloud_name: required('CLOUD_NAME'),
    api_key: required('CLOUD_API_KEY'),
    api_secret: required('CLOUD_API_SECRET'),
  });
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString }),
  });
  const ownerEmail = (
    process.env.DEMO_OWNER_EMAIL ?? required('ADMIN_BOOTSTRAP_EMAIL')
  ).toLowerCase();

  try {
    const owner = await prisma.user.findUnique({
      where: { email: ownerEmail },
      select: { id: true, email: true, fullName: true },
    });
    if (!owner)
      throw new Error(
        `Demo owner ${ownerEmail} does not exist. Run admin:seed or set DEMO_OWNER_EMAIL.`,
      );

    const partnerIds = new Map<string, string>();
    for (const definition of demoContracts) {
      const found = await prisma.partner.findUnique({
        where: {
          ownerId_email: { ownerId: owner.id, email: definition.partner.email },
        },
        select: { id: true, name: true },
      });
      const partner = found
        ? found.name === definition.partner.legacyName
          ? await prisma.partner.update({
              where: { id: found.id },
              data: { name: definition.partner.name },
              select: { id: true },
            })
          : found
        : await prisma.partner.create({
            data: {
              ownerId: owner.id,
              name: definition.partner.name,
              email: definition.partner.email,
              phone: definition.partner.phone,
              address: definition.partner.address,
            },
            select: { id: true },
          });
      partnerIds.set(definition.partner.email, partner.id);
    }

    let created = 0;
    let skipped = 0;
    for (const definition of demoContracts) {
      const existing = await prisma.contract.findUnique({
        where: { code: definition.code },
        select: { id: true, createdBy: true, title: true },
      });
      if (existing) {
        if (existing.createdBy !== owner.id)
          throw new Error(`Contract code ${definition.code} belongs to another owner.`);
        if (existing.title === definition.legacyTitle) {
          await prisma.contract.update({
            where: { id: existing.id },
            data: { title: definition.title },
          });
        }
        skipped += 1;
        continue;
      }
      const buffer = await createPdf(definition);
      const upload = await uploadPdf(buffer, `${definition.code}.pdf`);
      try {
        await prisma.contract.create({
          data: {
            code: definition.code,
            title: definition.title,
            status: ContractStatus.DRAFT,
            createdBy: owner.id,
            partnerId: partnerIds.get(definition.partner.email),
            effectiveDate: new Date(`${definition.effectiveDate}T00:00:00.000Z`),
            expiryDate: new Date(`${definition.expiryDate}T00:00:00.000Z`),
            versions: {
              create: {
                versionNumber: 1,
                fileUrl: upload.secure_url,
                filePublicId: upload.public_id,
                fileHash: `0x${createHash('sha256').update(buffer).digest('hex')}`,
                changeNote: 'Tai lieu mau phuc vu demo AI contract extraction.',
                createdBy: owner.id,
              },
            },
          },
        });
        created += 1;
      } catch (error) {
        await cloudinary.uploader.destroy(upload.public_id, {
          resource_type: 'raw',
        });
        throw error;
      }
    }
    process.stdout.write(
      `Demo data ready for ${owner.email} (${owner.fullName}): ${created} created, ${skipped} skipped.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

await seedDemo();
