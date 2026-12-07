import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { fakePortal } from '../scripts/assisted-application/portal-e2e.mjs';

const host = 'career55.successfactors.localhost';
const canonical = '/career?company=Fixture&career_job_req_id=77123&career_ns=job_application';

describe('SuccessFactors custom-domain portal fixture', () => {
  it('keeps the requisition through entry and login and accepts only its application', async () => {
    const { server, successFactorsCustom } = fakePortal();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const request = (path: string, method = 'GET', body = '', requestHost = host, cookie = '') => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path, method, headers: { host: requestHost, ...(cookie ? { cookie } : {}) } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }));
      });
      req.on('error', reject);
      req.end(body);
    });
    try {
      const entry = await request(canonical);
      expect(entry.status).toBe(302);
      const posting = new URL(entry.headers.location!);
      const listing = await request(`${posting.pathname}${posting.search}`, 'GET', '', posting.hostname);
      const cta = listing.body.match(/href="(https:\/\/career55\.successfactors\.localhost:[^"]+)"/);
      expect(cta).not.toBeNull();
      const target = new URL(cta![1]);
      expect(target.searchParams.getAll('career_job_req_id')).toEqual(['77123']);
      expect(target.searchParams.has('jobid')).toBe(false);
      successFactorsCustom.loginAfterClick = true;
      const loginPage = await request(`${target.pathname}${target.search}`);
      expect(loginPage.body).toContain('/sf/custom-domain-login');
      const login = await request('/sf/custom-domain-login', 'POST', 'email=synthetic%40applicant.invalid&password=Synthetic-Password-123%21');
      expect(login.status).toBe(303);
      expect(login.headers.location).toBe(canonical);
      const cookie = login.headers['set-cookie']?.[0]?.split(';')[0];
      expect(cookie).toBe('sfCustomSid=fixture-session');
      const withoutSession = await request(`${target.pathname}${target.search}`);
      expect(withoutSession.body).toContain('/sf/custom-domain-login');
      const applicationForm = await request(login.headers.location!, 'GET', '', host, cookie);
      expect(applicationForm.status).toBe(200);
      expect(applicationForm.body).toContain(`action="${canonical}"`);
      const cv = 'Content-Disposition: form-data; name="cv"; filename="candidate-cv.pdf"\r\n\r\n%PDF';
      for (const query of ['company=Fixture', 'career_job_req_id=77123&career_job_req_id=77123', 'career_job_req_id=77124']) {
        expect((await request(`/career?${query}`, 'POST', cv)).status).toBe(400);
      }
      expect(successFactorsCustom.applications).toHaveLength(0);
      const receipt = await request(canonical, 'POST', cv);
      expect(receipt.status).toBe(200);
      expect(receipt.body).toContain('Thank you for your application');
      expect(successFactorsCustom.applications).toEqual([{ hasCv: true }]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
