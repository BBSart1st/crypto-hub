import { Router } from 'express';
import { body } from 'express-validator';
import { AuthController } from '../controllers/auth.controller';
import { validate } from '../middleware/validation';
import { authenticate } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';

const router = Router();

// Регистрация
router.post(
  '/register',
  authRateLimiter,
  [
    body('email').isEmail().normalizeEmail(),
    body('password').isLength({ min: 8 }),
    body('accountType').isIn(['INDIVIDUAL', 'BUSINESS']),
  ],
  validate,
  AuthController.register
);

// Логин
router.post(
  '/login',
  authRateLimiter,
  [
    body('email').isEmail().normalizeEmail(),
    body('password').notEmpty(),
  ],
  validate,
  AuthController.login
);

// Логин через кошелек
router.post(
  '/wallet-login',
  authRateLimiter,
  [
    body('address').isLength({ min: 42, max: 42 }),
    body('signature').notEmpty(),
  ],
  validate,
  AuthController.walletLogin
);

// Проверка токена
router.get('/verify', AuthController.verifyToken);

// Защищенные роуты
router.get('/profile', authenticate, AuthController.getProfile);
router.put('/profile', authenticate, AuthController.updateProfile);
router.post('/logout', authenticate, AuthController.logout);

export default router;
