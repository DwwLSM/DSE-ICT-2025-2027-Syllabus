import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createPlatformRuntime } from '../server/app.js';
import { loadConfig } from '../server/config.js';

const tmpDirs: string[] = [];

function makeTestConfig(dataDir: string) {
  return loadConfig(
    {
      NODE_ENV: 'test',
      DATA_DIR: dataDir,
      CONTENT_SOURCE: 'local',
      CONTENT_DIR: path.resolve('fixtures/golden-content'),
      SESSION_SECRET: 'test-session-secret-for-vitest-integration-suite-2026',
    },
    process.cwd(),
  );
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Full-Stack API Integration (Auth, CSRF, RBAC, 4 Question Types, Restart Persistence)', () => {
  it('enforces first-run bootstrap, CSRF, RBAC draft rules, grades all 4 types, and persists across restarts', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ict-api-'));
    tmpDirs.push(dataDir);

    const runtime1 = await createPlatformRuntime({ config: makeTestConfig(dataDir) });

    // 1. /health works without auth
    const health = await request(runtime1.app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.dbJournalMode).toBe('wal');

    // 2. First-run admin bootstrap
    const meBefore = await request(runtime1.app).get('/api/auth/me');
    expect(meBefore.body.needsBootstrap).toBe(true);

    const adminAgent = request.agent(runtime1.app);
    const bootRes = await adminAgent.post('/api/auth/bootstrap').send({
      username: 'school_admin',
      displayName: 'ICT Admin',
      password: 'AdminPassword!2026',
    });
    expect(bootRes.status).toBe(201);
    const adminCsrf = bootRes.body.csrfToken as string;
    expect(bootRes.headers['set-cookie']?.[0]).toContain('HttpOnly');
    expect(bootRes.headers['set-cookie']?.[0]).toContain('SameSite=Lax');

    // Bootstrap permanently locks once 1+ user exists
    const bootAgain = await request(runtime1.app).post('/api/auth/bootstrap').send({
      username: 'attacker',
      password: 'Password!2026',
    });
    expect(bootAgain.status).toBe(409);

    // 3. CSRF enforcement on mutating endpoints
    const noCsrf = await adminAgent.post('/api/admin/classes').send({
      code: '5A',
      name: 'Form 5A ICT',
    });
    expect(noCsrf.status).toBe(403);

    const createCls = await adminAgent
      .post('/api/admin/classes')
      .set('X-CSRF-Token', adminCsrf)
      .send({ code: '5A', name: 'Form 5A ICT', academicYear: '2026-2027' });
    expect(createCls.status).toBe(201);

    // 4. Admin can preview draft items
    const adminWithDrafts = await adminAgent.get('/api/content/questions?includeDrafts=true');
    expect(adminWithDrafts.status).toBe(200);
    expect(
      (adminWithDrafts.body.questions as Array<{ status: string }>).some(
        (q) => q.status === 'draft',
      ),
    ).toBe(true);

    // 5. Student registration & RBAC guarantees
    const studentAgent = request.agent(runtime1.app);
    const regRes = await studentAgent.post('/api/auth/register').send({
      username: 's26101',
      displayName: 'Wong Siu Ling',
      password: 'StudentPass!2026',
      classCode: '5A',
    });
    expect(regRes.status).toBe(201);
    const studentCsrf = regRes.body.csrfToken as string;

    // Student cannot see draft questions even when requesting includeDrafts=true
    const studentQs = await studentAgent.get('/api/content/questions?includeDrafts=true');
    expect(studentQs.status).toBe(200);
    expect(
      (studentQs.body.questions as Array<{ status: string }>).every((q) => q.status === 'verified'),
    ).toBe(true);

    // Student cannot access teacher/admin routes
    const studentToTeacher = await studentAgent.get('/api/analytics/teacher/progress');
    expect(studentToTeacher.status).toBe(403);

    // 6. Student completes all 4 question types
    const mcqRes = await studentAgent
      .post('/api/practice/mcq/grade')
      .set('X-CSRF-Token', studentCsrf)
      .send({ questionId: 'CA-MCQ-001', option: 'A' });
    expect(mcqRes.status).toBe(200);
    expect(mcqRes.body.correct).toBe(true);

    const sqlRes = await studentAgent
      .post('/api/practice/sql/grade')
      .set('X-CSRF-Token', studentCsrf)
      .send({
        questionId: 'E2A-SQL-001',
        sql: `SELECT s.student_id, s.name
              FROM students s
              LEFT JOIN loans l ON s.student_id = l.student_id
              WHERE l.loan_id IS NULL
              ORDER BY s.student_id ASC;`,
      });
    expect(sqlRes.status).toBe(200);
    expect(sqlRes.body.correct).toBe(true);

    const traceRes = await studentAgent
      .post('/api/practice/trace/grade')
      .set('X-CSRF-Token', studentCsrf)
      .send({
        questionId: 'CD-TRACE-001',
        rows: [
          ['1', '7', '7', '1'],
          ['2', '2', '7', '1'],
          ['3', '9', '9', '2'],
        ],
      });
    expect(traceRes.status).toBe(200);
    expect(traceRes.body.correct).toBe(true);

    const revealRes = await studentAgent
      .post('/api/practice/structured/reveal')
      .set('X-CSRF-Token', studentCsrf)
      .send({ questionId: 'E2B-STRUCT-001' });
    expect(revealRes.status).toBe(200);
    expect(revealRes.body.marking_scheme).toHaveLength(4);

    const selfCheckRes = await studentAgent
      .post('/api/practice/structured/self-check')
      .set('X-CSRF-Token', studentCsrf)
      .send({
        questionId: 'E2B-STRUCT-001',
        answerText: 'Use HttpOnly and Secure flags.',
        checkedIndices: [0, 1, 2, 3],
        reflection: 'Clear and concise.',
      });
    expect(selfCheckRes.status).toBe(200);
    expect(selfCheckRes.body.awardedMarks).toBe(4);

    // 7. Teacher/Admin CSV export works
    const csvRes = await adminAgent.get('/api/analytics/teacher/export.csv?classCode=5A');
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('s26101');
    expect(csvRes.text).toContain('Wong Siu Ling');

    runtime1.close();

    // 8. Restart runtime against same dataDir and confirm progress persisted in /data/app.db
    const runtime2 = await createPlatformRuntime({ config: makeTestConfig(dataDir) });
    const student2 = request.agent(runtime2.app);
    const loginRes = await student2.post('/api/auth/login').send({
      username: 's26101',
      password: 'StudentPass!2026',
    });
    expect(loginRes.status).toBe(200);

    const masteryRes = await student2.get('/api/analytics/mastery');
    expect(masteryRes.status).toBe(200);
    expect(masteryRes.body.summary.masteredQuestions).toBe(4);
    runtime2.close();
  });
});
