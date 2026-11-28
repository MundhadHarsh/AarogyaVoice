import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export type UserRole = 'Admin' | 'Radiologist' | 'Pathologist';

export interface AuthUser {
  id: number;
  email: string;
  fullName: string;
  role: UserRole;
  registrationNo: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export const AUTH_COOKIE_NAME = 'vr_token';

/** Signs a JWT for an authenticated clinician or admin. */
export function signAuthToken(user: AuthUser): string {
  return jwt.sign(user, env.jwtSecret, { expiresIn: '12h' });
}

/** Sets the JWT inside an HTTP-only cookie. */
export function setAuthCookie(res: Response, token: string): void {
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.cookieSecure,
    maxAge: 12 * 60 * 60 * 1000,
    path: '/',
  });
}

/** Clears the authentication cookie. */
export function clearAuthCookie(res: Response): void {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.cookieSecure,
    path: '/',
  });
}

/** Verifies the HTTP-only JWT cookie and attaches req.user. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = req.cookies?.[AUTH_COOKIE_NAME];
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const decoded = jwt.verify(token, env.jwtSecret) as AuthUser;
    req.user = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Session expired or invalid' });
  }
}

/** Enforces role-based access control for protected routes. */
export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: `Forbidden: requires role ${roles.join(' or ')}` });
      return;
    }
    next();
  };
}
