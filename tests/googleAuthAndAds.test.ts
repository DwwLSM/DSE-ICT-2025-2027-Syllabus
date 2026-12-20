import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { shouldRenderAdSlots } from '../client/src/ads/visibility.js';
import { createPlatformRuntime } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const tmpDirs: string[] = [];

function mkDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-oauth-ads-'));
  tmpDirs.push(dir);
  return dir;
}

function makeFakeJwt(claims: Record<string, unknown>): string {
  const b64u = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '');
  return `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u(claims)}.fakesig`;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Optional Google Sign-In & Decoupled Ad Slot Architecture', () => {
  it('degrades gracefully when AUTH_GOOGLE_ENABLED=true without credentials and when AUTH_GOOGLE_ENABLED=false', async () => {
    // 1. Default-on without credentials
    const dir1 = mkDir();
    const rt1 = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir1,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-google-fallback-checks-2026',
          AUTH_GOOGLE_ENABLED: 'true',
        },
        process.cwd(),
      ),
    });

    const me1 = await request(rt1.app).get('/api/auth/me');
    expect(me1.status).toBe(200);
    expect(me1.body.publicConfig.auth).toEqual({
      googleEnabled: true,
      googleConfigured: false,
    });
    expect(me1.body.publicConfig.ads.enabled).toBe(true);
    expect(me1.body.publicConfig.ads.provider).toBe('placeholder');

    const start1 = await request(rt1.app).get('/api/auth/google');
    expect(start1.status).toBe(503);
    rt1.close();

    // 2. Explicitly disabled
    const dir2 = mkDir();
    const rt2 = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir2,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-google-disabled-checks-2026',
          AUTH_GOOGLE_ENABLED: 'false',
          ADS_ENABLED: 'false',
        },
        process.cwd(),
      ),
    });

    const me2 = await request(rt2.app).get('/api/auth/me');
    expect(me2.body.publicConfig.auth).toEqual({
      googleEnabled: false,
      googleConfigured: false,
    });
    expect(me2.body.publicConfig.ads.enabled).toBe(false);

    const start2 = await request(rt2.app).get('/api/auth/google');
    expect(start2.status).toBe(404);
    rt2.close();
  });

  it('completes full PKCE/OIDC Google Sign-In, blocks state forgery, and persists ad-free entitlements', async () => {
    const dir = mkDir();
    let capturedNonce = '';
    const clientId = 'test-client-123.apps.googleusercontent.com';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === 'https://oauth2.googleapis.com/token') {
        const bodyStr = String(init?.body ?? '');
        expect(bodyStr).toContain('grant_type=authorization_code');
        expect(bodyStr).toContain('code=valid-auth-code');
        expect(bodyStr).toContain('code_verifier=');
        const idToken = makeFakeJwt({
          iss: 'https://accounts.google.com',
          aud: clientId,
          sub: 'google-sub-998877',
          nonce: capturedNonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
          email: 's26888@school.edu.hk',
          name: 'Lam Wing Yee',
          picture: 'https://lh3.googleusercontent.com/a/example',
        });
        return new Response(JSON.stringify({ id_token: idToken, access_token: 'mock-at' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const rt = await createPlatformRuntime({
      config: loadConfig(
        {
          NODE_ENV: 'test',
          DATA_DIR: dir,
          CONTENT_SOURCE: 'local',
          CONTENT_DIR: path.resolve('fixtures/golden-content'),
          SESSION_SECRET: 'test-secret-for-google-oauth-flow-2026-xyz',
          BOOTSTRAP_ADMIN_USERNAME: 'admin',
          BOOTSTRAP_ADMIN_PASSWORD: 'AdminPassword!2026',
          AUTH_GOOGLE_ENABLED: 'true',
          GOOGLE_CLIENT_ID: clientId,
          GOOGLE_CLIENT_SECRET: 'test-google-secret',
          ADS_ENABLED: 'true',
          AD_PROVIDER: 'adsense',
          ADSENSE_CLIENT_ID: 'ca-pub-1234567890123456',
          ADSENSE_SLOT_LEFT: '1111111111',
          ADSENSE_SLOT_RIGHT: '2222222222',
          ADS_TXT_CONTENT: 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0',
        },
        process.cwd(),
      ),
      fetchImpl: mockFetch,
    });

    // Verify /ads.txt & dynamic AdSense CSP
    const adsTxt = await request(rt.app).get('/ads.txt');
    expect(adsTxt.status).toBe(200);
    expect(adsTxt.text).toContain('pub-1234567890123456');
    expect(adsTxt.headers['content-security-policy']).toContain('pagead2.googlesyndication.com');

    // Step 1: Begin Google OAuth
    const agent = request.agent(rt.app);
    const initRes = await agent.get('/api/auth/google');
    expect(initRes.status).toBe(302);
    const redirectLocation = new URL(initRes.headers.location!);
    expect(redirectLocation.origin).toBe('https://accounts.google.com');
    expect(redirectLocation.searchParams.get('code_challenge_method')).toBe('S256');
    expect(redirectLocation.searchParams.get('state')).toBeTruthy();
    capturedNonce = redirectLocation.searchParams.get('nonce')!;

    // Forged state must be rejected
    const forged = await agent.get(`/api/auth/google/callback?code=valid-auth-code&state=forged-state`);
    expect(forged.status).toBe(400);

    // Re-initiate cleanly (since forged callback cleared cookie)
    const initRes2 = await agent.get('/api/auth/google');
    const loc2 = new URL(initRes2.headers.location!);
    const state2 = loc2.searchParams.get('state')!;
    capturedNonce = loc2.searchParams.get('nonce')!;

    // Step 2: Valid callback creates Google user and issues session cookie
    const cbRes = await agent.get(
      `/api/auth/google/callback?code=valid-auth-code&state=${encodeURIComponent(state2)}`,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.location).toBe('/');

    const meRes = await agent.get('/api/auth/me');
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.authProvider).toBe('google');
    expect(meRes.body.user.email).toBe('s26888@school.edu.hk');
    expect(meRes.body.user.displayName).toBe('Lam Wing Yee');
    expect(meRes.body.user.planTier).toBe('free');
    expect(meRes.body.user.isAdFree).toBe(false);

    // Step 3: Admin upgrades user to supporter (ad-free) and verifies persistence
    const adminAgent = request.agent(rt.app);
    const loginAdmin = await adminAgent
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'AdminPassword!2026' });
    const adminCsrf = loginAdmin.body.csrfToken as string;

    const upgrade = await adminAgent
      .patch(`/api/admin/users/${meRes.body.user.id}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ role: 'student', classId: null, planTier: 'supporter', isAdFree: true });
    expect(upgrade.status).toBe(200);
    expect(upgrade.body.user.isAdFree).toBe(true);
    expect(upgrade.body.user.planTier).toBe('supporter');

    const meAfter = await agent.get('/api/auth/me');
    expect(meAfter.body.user.isAdFree).toBe(true);

    rt.close();
  });

  it('enforces single ad visibility gate cleanly across all config and user states', () => {
    const baseAds = {
      enabled: true,
      provider: 'placeholder' as const,
      adsenseClientId: null,
      slots: { left: null, right: null },
      sponsor: null,
    };

    expect(shouldRenderAdSlots(baseAds, { isAdFree: false, planTier: 'free' })).toBe(true);
    expect(shouldRenderAdSlots({ ...baseAds, enabled: false }, { isAdFree: false, planTier: 'free' })).toBe(false);
    expect(shouldRenderAdSlots({ ...baseAds, provider: 'none' }, { isAdFree: false, planTier: 'free' })).toBe(false);
    expect(shouldRenderAdSlots(baseAds, { isAdFree: true, planTier: 'free' })).toBe(false);
    expect(shouldRenderAdSlots(baseAds, { isAdFree: false, planTier: 'supporter' })).toBe(false);
    expect(shouldRenderAdSlots(baseAds, { isAdFree: false, planTier: 'school_licensed' })).toBe(false);
  });
});
