import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('returns an ok status with an ISO timestamp', () => {
    const response = new HealthController().check();

    expect(response.status).toBe('ok');
    expect(Number.isNaN(Date.parse(response.timestamp))).toBe(false);
  });
});
