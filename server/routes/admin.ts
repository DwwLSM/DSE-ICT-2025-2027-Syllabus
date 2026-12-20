/**
 * Admin Content Sync, Class & User Role Management Routes
 *
 * State Invariants:
 * - Content sync status is readable by teachers and admins; triggering sync, creating classes, and changing user roles require `'admin'` + valid CSRF token.
 * - Prevents the last remaining admin from demoting themselves (avoiding accidental lockout).
 *
 * Ownership & Boundaries:
 * - Coordinates `ContentManager.syncNow()` and administrative mutations on `AppStore`.
 *
 * Concurrency & Performance:
 * - Concurrent sync button clicks coalesce safely inside `ContentManager`.
 *
 * Non-Goals / Anti-Patterns:
 * - Never expose `CONTENT_GITHUB_TOKEN` or password hashes in any admin response.
 */

import { Router } from 'express';
import type { PlanTier, UserRole } from '../../shared/types.js';
import type { ContentManager } from '../content/contentManager.js';
import type { AppStore } from '../db/appStore.js';
import { requireAuth, requireCsrf, requireRole } from '../security/middleware.js';

const VALID_ROLES = new Set<UserRole>(['student', 'teacher', 'admin']);
const VALID_PLANS = new Set<PlanTier>(['free', 'supporter', 'school_licensed']);

export function createAdminRouter(contentManager: ContentManager, store: AppStore): Router {
  const router = Router();
  router.use(requireAuth);

  router.get('/content/status', requireRole('teacher', 'admin'), (_req, res) => {
    res.json(contentManager.getStatus());
  });

  router.post('/content/sync', requireRole('admin'), requireCsrf, async (req, res) => {
    const user = req.authUser!;
    const result = await contentManager.syncNow(user.id);
    const status = contentManager.getStatus();

    if (!result.ok) {
      res.status(422).json({
        ok: false,
        error: result.error,
        diagnostics: result.diagnostics,
        status,
      });
      return;
    }

    res.json({
      ok: true,
      diagnostics: result.diagnostics,
      status,
    });
  });

  router.get('/classes', requireRole('teacher', 'admin'), (_req, res) => {
    res.json({ classes: store.listClasses() });
  });

  router.post('/classes', requireRole('admin'), requireCsrf, (req, res) => {
    const { code, name, academicYear } = req.body as {
      code?: unknown;
      name?: unknown;
      academicYear?: unknown;
    };
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{2,16}$/.test(code.trim())) {
      res.status(400).json({ error: 'Class code must be 2–16 letters/digits (e.g., 5A, 6ICT).' });
      return;
    }
    if (typeof name !== 'string' || name.trim().length < 2) {
      res.status(400).json({ error: 'Class name is required.' });
      return;
    }
    if (store.findClassByCode(code)) {
      res.status(409).json({ error: `Class "${code.trim().toUpperCase()}" already exists.` });
      return;
    }

    const created = store.createClass(
      code,
      name,
      typeof academicYear === 'string' && academicYear.trim() ? academicYear.trim() : '2026-2027',
    );
    res.status(201).json({ class: created });
  });

  router.get('/users', requireRole('admin'), (_req, res) => {
    res.json({
      users: store.listUsers(),
      classes: store.listClasses(),
    });
  });

  router.patch('/users/:id', requireRole('admin'), requireCsrf, (req, res) => {
    const targetId = Number.parseInt(String(req.params.id), 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }

    const { role, classId, planTier, isAdFree } = req.body as {
      role?: unknown;
      classId?: unknown;
      planTier?: unknown;
      isAdFree?: unknown;
    };
    if (typeof role !== 'string' || !VALID_ROLES.has(role as UserRole)) {
      res.status(400).json({ error: 'Role must be student, teacher, or admin.' });
      return;
    }

    if (planTier !== undefined && (typeof planTier !== 'string' || !VALID_PLANS.has(planTier as PlanTier))) {
      res.status(400).json({ error: 'planTier must be free, supporter, or school_licensed.' });
      return;
    }

    if (isAdFree !== undefined && typeof isAdFree !== 'boolean') {
      res.status(400).json({ error: 'isAdFree must be a boolean.' });
      return;
    }

    const existing = store.findUserById(targetId);
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Prevent locking out the last admin
    if (existing.role === 'admin' && role !== 'admin') {
      const adminCount = store.listUsers().filter((u) => u.role === 'admin').length;
      if (adminCount <= 1) {
        res.status(400).json({ error: 'Cannot demote the last remaining administrator.' });
        return;
      }
    }

    let resolvedClassId: number | null = null;
    if (classId !== null && classId !== undefined && classId !== '') {
      const parsed = Number(classId);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        res.status(400).json({ error: 'Invalid classId.' });
        return;
      }
      resolvedClassId = parsed;
    }

    const updated = store.updateUserRoleAndClass(targetId, role as UserRole, resolvedClassId, {
      planTier: planTier as PlanTier | undefined,
      isAdFree: isAdFree as boolean | undefined,
    });
    res.json({ user: updated });
  });

  return router;
}
