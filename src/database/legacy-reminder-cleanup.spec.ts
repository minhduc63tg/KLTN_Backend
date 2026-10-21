import { readFileSync } from 'node:fs';
import { Prisma } from '../generated/prisma/client.js';
import * as enums from '../generated/prisma/enums.js';

const schema = readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
const migration = readFileSync(
  new URL(
    '../../prisma/migrations/20261021020000_remove_legacy_reminders/migration.sql',
    import.meta.url,
  ),
  'utf8',
);

describe('Legacy reminder queue cleanup invariants', () => {
  it('regenerates Prisma Client without the unused model or reminder-type enum', () => {
    expect(Object.keys(Prisma.ModelName)).not.toContain('Reminder');
    expect(Object.keys(enums)).not.toContain('ReminderType');
    expect(Prisma.ModelName.Notification).toBe('Notification');
    expect(schema).not.toMatch(/^model Reminder\s*\{/m);
  });

  it('removes only the legacy contract relation and keeps the notification relation', () => {
    const contract = schema.match(/^model Contract\s*\{([\s\S]*?)^\}/m)?.[1];
    expect(contract).toBeDefined();
    expect(contract).not.toMatch(/\breminders\s+Reminder/);
    expect(contract).toMatch(/\bnotifications\s+Notification\[\]/);
  });

  it('preserves the email delivery enum still used by notifications', () => {
    expect(Object.keys(enums.ReminderStatus)).toEqual(['PENDING', 'SENT', 'FAILED', 'CANCELLED']);
    const notification = schema.match(/^model Notification\s*\{([\s\S]*?)^\}/m)?.[1];
    expect(notification).toMatch(/\bstatus\s+ReminderStatus/);
    expect(migration).not.toMatch(/DROP TYPE\s+(?:"public"\.)?"reminder_status"/i);
  });

  it('locks and guards the exact legacy table inside a transaction without cascading drops', () => {
    expect(migration).toMatch(/^BEGIN;/);
    expect(migration).toMatch(/COMMIT;\s*$/);
    const lock = migration.indexOf('LOCK TABLE "public"."reminders" IN ACCESS EXCLUSIVE MODE');
    const guard = migration.indexOf('IF EXISTS (SELECT 1 FROM "public"."reminders")');
    const drop = migration.indexOf('DROP TABLE "public"."reminders";');
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(guard).toBeGreaterThan(lock);
    expect(drop).toBeGreaterThan(guard);
    expect(migration).toContain("USING ERRCODE = '23514'");
    expect(migration.match(/DROP TABLE\b/g)).toHaveLength(1);
    expect(migration).not.toMatch(/DROP[^;]*\bCASCADE\b/);
  });
});
