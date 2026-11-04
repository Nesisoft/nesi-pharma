import jwt from 'jsonwebtoken';
import db from '../config/database.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('auth');

const JWT_SECRET = process.env.JWT_SECRET || 'adurofie-pms-secret-key-change-in-production';

/**
 * Middleware to verify JWT token and attach user to request
 */
export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'No authentication token provided'
        }
      });
    }

    const token = authHeader.split(' ')[1];

    try {
      const decoded = jwt.verify(token, JWT_SECRET);

      // Get user from database
      const user = await db('users')
        .where({ id: decoded.userId, is_active: 1 })
        .first();

      if (!user) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'User not found or inactive'
          }
        });
      }

      // Verify session is still valid
      const session = await db('sessions')
        .where({ user_id: user.id, token })
        .where('expires_at', '>', new Date().toISOString())
        .first();

      if (!session) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'SESSION_EXPIRED',
            message: 'Session has expired'
          }
        });
      }

      // Attach user info to request
      req.user = {
        id: user.id,
        organization_id: user.organization_id,
        branch_id: user.branch_id,
        username: user.username,
        role: user.role
      };

      next();
    } catch (jwtError) {
      if (jwtError.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          error: {
            code: 'TOKEN_EXPIRED',
            message: 'Token has expired'
          }
        });
      }
      throw jwtError;
    }
  } catch (error) {
    log.error({ err: error }, 'Auth middleware error');
    return res.status(401).json({
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid authentication token'
      }
    });
  }
};

/**
 * Middleware to check if user has required role
 */
export const requireRole = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Authentication required'
        }
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: `This action requires one of these roles: ${roles.join(', ')}`
        }
      });
    }

    next();
  };
};

/**
 * Generate JWT token
 */
export const generateToken = (userId) => {
  return jwt.sign(
    { userId },
    JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
  );
};

export default authenticate;
