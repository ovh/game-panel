import { Router, type Request, type Response } from 'express';
import { type AuthenticatedRequest, authMiddleware, requireGlobalPermission } from '../middleware/auth.js';
import { comparePasswords, generateToken, hashPassword } from '../utils/auth.js';
import { userRepository, serverMemberRepository } from '../database/index.js';
import { asNonEmptyString } from './users.js';
import { sendRouteError } from '../utils/routeErrors.js';
import { PERMISSIONS } from '../permissions.js';
import { requireBodyObject } from '../utils/httpValidation.js';
import { LoginRateLimiter, validateGlobalPermissionsGrant } from './securityHelpers.js';

const router = Router();

function isStrongEnoughPassword(password: string): boolean {
  return password.length >= 8;
}

function normalizeUsername(value: string): string {
  return value.trim();
}

function isValidUsername(value: string): boolean {
  return value.length > 0 && value.length <= 12;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const arr = value
    .filter((x) => typeof x === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  if (arr.length !== value.length) return null;
  return arr;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const LOGIN_RATE_WINDOW_MS = readPositiveIntEnv('LOGIN_RATE_WINDOW_MS', 15 * 60_000);
const LOGIN_RATE_MAX_ATTEMPTS = readPositiveIntEnv('LOGIN_RATE_MAX_ATTEMPTS', 10);
const LOGIN_RATE_BLOCK_MS = readPositiveIntEnv('LOGIN_RATE_BLOCK_MS', 15 * 60_000);

// Valid 60-character bcrypt hash (cost 10) for dummy comparison on missing users.
const DUMMY_PASSWORD_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8dY6J6J6J6J6J6J6J6J6J6J6J6J6J6';

const loginRateLimiter = new LoginRateLimiter({
  windowMs: LOGIN_RATE_WINDOW_MS,
  maxAttempts: LOGIN_RATE_MAX_ATTEMPTS,
  blockMs: LOGIN_RATE_BLOCK_MS,
});

const changePasswordRateLimiter = new LoginRateLimiter({
  windowMs: LOGIN_RATE_WINDOW_MS,
  maxAttempts: LOGIN_RATE_MAX_ATTEMPTS,
  blockMs: LOGIN_RATE_BLOCK_MS,
});

function normalizeIp(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
}

function getClientIp(req: Request): string {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return normalizeIp(req.ip);
  }

  if (typeof req.socket.remoteAddress === 'string' && req.socket.remoteAddress.trim()) {
    return normalizeIp(req.socket.remoteAddress);
  }

  return 'unknown';
}

function ensureRateLimit(
  limiter: LoginRateLimiter,
  req: Request,
  res: Response,
  identifier: string,
  errorMessage: string
): boolean {
  const retryMs = limiter.getRetryAfterMs(getClientIp(req), identifier, Date.now());
  if (retryMs <= 0) return true;

  const retryAfterSeconds = Math.max(1, Math.ceil(retryMs / 1000));
  res.setHeader('Retry-After', String(retryAfterSeconds));
  res.status(429).json({ error: errorMessage, retryAfterSeconds });
  return false;
}

function ensureLoginRateLimit(req: Request, res: Response, identifier: string): boolean {
  return ensureRateLimit(loginRateLimiter, req, res, identifier, 'Too many login attempts');
}

function noteLoginFailure(req: Request, identifier: string): void {
  loginRateLimiter.recordFailure(getClientIp(req), identifier, Date.now());
}

function clearLoginFailures(identifier: string): void {
  loginRateLimiter.clearIdentifier(identifier);
}

// POST /api/auth/register
router.post(
  '/register',
  authMiddleware,
  requireGlobalPermission(PERMISSIONS.users.manage),
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      const body = requireBodyObject(req.body);
      const username = asNonEmptyString(body.username);
      const password = asNonEmptyString(body.password);
      const confirmPassword = asNonEmptyString(body.confirmPassword);

      const globalPermissionsRaw = body.globalPermissions;

      let globalPermissions: string[] | undefined = undefined;

      if (globalPermissionsRaw !== undefined) {
        const parsed = asStringArray(globalPermissionsRaw);

        if (parsed === null) {
          return res.status(400).json({ error: 'globalPermissions must be an array of strings' });
        }

        const isRoot = Boolean(req.user?.isRoot);
        const callerPermissions = isRoot
          ? []
          : await userRepository.getGlobalPermissions(req.user!.userId);
        const validation = validateGlobalPermissionsGrant({
          requested: parsed,
          isRoot,
          callerPermissions,
        });
        if (!validation.ok) {
          return res.status(validation.status).json({ error: validation.error });
        }

        globalPermissions = parsed;
      }

      if (!username || !password || !confirmPassword) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      const normalizedUsername = normalizeUsername(username);
      if (!isValidUsername(normalizedUsername)) {
        return res.status(400).json({ error: 'Username must be between 1 and 12 characters' });
      }

      if (password !== confirmPassword) {
        return res.status(400).json({ error: 'Passwords do not match' });
      }

      if (!isStrongEnoughPassword(password)) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }

      const existingByUsername = await userRepository.findByUsername(normalizedUsername);
      if (existingByUsername) {
        return res.status(409).json({ error: 'Username already exists' });
      }

      const passwordHash = await hashPassword(password);

      // Create user (enabled by default)
      const userId = await userRepository.create(normalizedUsername, passwordHash, {
        globalPermissions,
      });

      const user = await userRepository.findById(userId!);
      if (!user) {
        throw new Error('Created user could not be loaded');
      }

      return res.status(201).json({
        success: true,
        user: {
          id: user.id,
          username: user.username,
          isRoot: Boolean(user.is_root),
          isEnabled: Boolean(user.is_enabled),
          globalPermissions,
        },
      });
    } catch (error) {
      return sendRouteError(res, error, {
        route: 'ROUTE:AUTH:REGISTER',
        fallbackMessage: 'Registration failed',
      });
    }
  }
);

// POST /api/auth/login
router.post('/login', async (req: Request, res: Response) => {
  try {
    const body = requireBodyObject(req.body);
    const identifier = asNonEmptyString(body.username);
    const password = asNonEmptyString(body.password);

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const normalizedIdentifier = normalizeUsername(identifier);
    if (!isValidUsername(normalizedIdentifier)) {
      return res.status(400).json({ error: 'Username must be between 1 and 12 characters' });
    }

    if (!ensureLoginRateLimit(req, res, normalizedIdentifier)) {
      return;
    }

    const user = await userRepository.findByUsername(normalizedIdentifier);
    if (!user) {
      await comparePasswords(password, DUMMY_PASSWORD_HASH);
      noteLoginFailure(req, normalizedIdentifier);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const validPassword = await comparePasswords(password, user.password_hash);
    if (!validPassword || !user.is_enabled) {
      noteLoginFailure(req, normalizedIdentifier);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    clearLoginFailures(normalizedIdentifier);

    const token = generateToken({
      userId: user.id,
      username: user.username,
      isRoot: Boolean(user.is_root),
      tokenVersion: user.token_version,
    });

    return res.json({
      success: true,
      user: {
        id: user.id,
        username: user.username,
        isRoot: Boolean(user.is_root),
        isEnabled: Boolean(user.is_enabled),
      },
      token,
    });
  } catch (error) {
    return sendRouteError(res, error, {
      route: 'ROUTE:AUTH:LOGIN',
      fallbackMessage: 'Login failed',
    });
  }
});

// GET /api/auth/me
router.get('/me', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = req.user!.userId;

    const user = await userRepository.findById(userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const isRoot = Boolean(user.is_root);

    const globalPermissions = isRoot
      ? ['*']
      : await userRepository.getGlobalPermissions(userId);

    const serverRows = await serverMemberRepository.listByUser(userId);

    const serverPermissions = serverRows.map((r) => {
      let permissions: string[] = [];
      try {
        const parsed = JSON.parse(r.permissions_json ?? '[]');
        if (Array.isArray(parsed)) permissions = parsed.filter((x) => typeof x === 'string');
      } catch {
        // Keep an empty permission list if parsing fails.
      }

      return {
        serverId: r.server_id,
        permissions,
      };
    });

    return res.json({
      user: {
        id: user.id,
        username: user.username,
        isRoot,
        isEnabled: Boolean(user.is_enabled),
      },
      permissions: {
        global: globalPermissions,
        servers: serverPermissions,
      },
    });
  } catch (error) {
    return sendRouteError(res, error, {
      route: 'ROUTE:AUTH:ME',
      fallbackMessage: 'Failed to fetch user',
    });
  }
});

// POST /api/auth/change-password
router.post('/change-password', authMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rateId = `user:${req.user!.userId}`;
    if (!ensureRateLimit(changePasswordRateLimiter, req, res, rateId, 'Too many password change attempts')) {
      return;
    }

    const body = requireBodyObject(req.body);
    const currentPassword = asNonEmptyString(body.currentPassword);
    const newPassword = asNonEmptyString(body.newPassword);
    const confirmPassword = asNonEmptyString(body.confirmPassword);

    if (!currentPassword || !newPassword || !confirmPassword) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: 'New passwords do not match' });
    }

    if (!isStrongEnoughPassword(newPassword)) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must be different from current password' });
    }

    const user = await userRepository.findById(req.user!.userId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const validPassword = await comparePasswords(currentPassword, user.password_hash);
    if (!validPassword) {
      changePasswordRateLimiter.recordFailure(getClientIp(req), rateId, Date.now());
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    changePasswordRateLimiter.clearIdentifier(rateId);

    const newPasswordHash = await hashPassword(newPassword);
    await userRepository.updatePassword(req.user!.userId, newPasswordHash);

    const refreshed = await userRepository.findById(req.user!.userId);
    const token = refreshed
      ? generateToken({
          userId: refreshed.id,
          username: refreshed.username,
          isRoot: Boolean(refreshed.is_root),
          tokenVersion: refreshed.token_version,
        })
      : undefined;

    return res.json({ success: true, message: 'Password changed successfully', token });
  } catch (error) {
    return sendRouteError(res, error, {
      route: 'ROUTE:AUTH:CHANGE_PASSWORD',
      fallbackMessage: 'Failed to change password',
    });
  }
});

export default router;
