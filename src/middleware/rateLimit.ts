import rateLimit from 'express-rate-limit';

// Лимит для аутентифицированных пользователей
export const userRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 100, // 100 запросов
  message: 'Слишком много запросов, попробуйте позже',
  skip: (req) => {
    // Пропускаем health check
    return req.path === '/health';
  },
});

// Лимит для аутентификации
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 10, // 10 попыток входа
  message: 'Слишком много попыток входа, попробуйте позже',
});

// Лимит для партнерского API
export const partnerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 час
  max: 100, // 100 запросов в час
  message: 'Превышен лимит запросов для партнера',
  keyGenerator: (req) => {
    // Используем API ключ для лимита
    return req.headers['x-api-key'] as string || req.ip;
  },
});
