import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { PrismaClient } from '@prisma/client';
import { createRedisClient } from './config/redis'; // предполагается, что вы экспортируете функцию создания клиента
import { errorHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';

// Импорт роутов (исправлены пробелы в путях)
import authRoutes from './routes/auth.routes';
import walletRoutes from './routes/wallet.routes';

const app = express();
const PORT = parseInt(process.env.PORT || '3001', 10);

// Netlify фронтенд URL — УБРАНЫ ЛИШНИЕ ПРОБЕЛЫ
const FRONTEND_URL = 'https://crypto-hub-pro.netlify.app';

// Глобальные экземпляры
const prisma = new PrismaClient();
const redisClient = createRedisClient(); // должен возвращать подключенный клиент (ioredis или redis)

// Безопасность
app.use(helmet());

// CORS для Netlify
app.use(
  cors({
    origin: [FRONTEND_URL, 'http://localhost:3000'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
  })
);

// Парсинг JSON
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  message: 'Too many requests, please try again later.',
});
app.use('/api/', limiter);

// Логирование запросов
app.use(requestLogger);

// Health check
app.get('/health', async (req, res) => {
  let dbStatus = 'unknown';
  let redisStatus = 'unknown';

  try {
    await prisma.$queryRaw`SELECT 1`;
    dbStatus = 'ok';
  } catch {
    dbStatus = 'error';
  }

  try {
    await redisClient.ping();
    redisStatus = 'ok';
  } catch {
    redisStatus = 'error';
  }

  res.status(200).json({
    status: dbStatus === 'ok' && redisStatus === 'ok' ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    service: 'crypto-hub-pro-api',
    version: '1.0.0',
    frontend: FRONTEND_URL,
    dependencies: {
      postgres: dbStatus,
      redis: redisStatus,
    },
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/wallet', walletRoutes);

// Swagger placeholder
app.use('/api-docs', (req, res) => {
  res.json({
    message: 'API Documentation',
    endpoints: [
      'GET  /health',
      'POST /api/auth/register',
      'POST /api/auth/login',
      'POST /api/auth/wallet-login',
      'GET  /api/auth/verify',
      'GET  /api/wallet/balance',
      'GET  /api/wallet/transactions',
    ],
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Route not found',
    path: req.originalUrl,
    method: req.method,
  });
});

// Error handler
app.use(errorHandler);

// Graceful shutdown
async function gracefulShutdown(signal: string) {
  console.log(`\n📴 ${signal} получен. Завершение работы...`);

  try {
    await prisma.$disconnect();
    await redisClient.quit(); // или .disconnect(), в зависимости от библиотеки
    console.log('✅ Ресурсы освобождены');
    process.exit(0);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    console.error('❌ Ошибка завершения:', errorMessage);
    process.exit(1);
  }
}

// Обработка сигналов
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Обработка ошибок
process.on('uncaughtException', (error) => {
  console.error('💥 Необработанное исключение:', error);
  gracefulShutdown('UNCAUGHT_EXCEPTION');
});

process.on('unhandledRejection', (reason) => {
  const errorMessage = reason instanceof Error ? reason.message : String(reason);
  console.error('💥 Необработанный промис:', errorMessage);
});

// Запуск сервера
async function startServer() {
  // Подключаем Redis (если connect() не вызывается автоматически)
  if (typeof redisClient.connect === 'function') {
    await redisClient.connect();
  }

  app.listen(PORT, () => {
    console.log(`
🚀 Crypto Hub Pro Backend запущен! 
📍 Порт: ${PORT}
🌍 Окружение: ${process.env.NODE_ENV || 'development'}
📅 ${new Date().toLocaleString()}

🔗 Frontend: ${FRONTEND_URL}
📚 API: http://localhost:${PORT}/api-docs
🏥 Health: http://localhost:${PORT}/health

⚠️ Внимание: Swap и Lending функционал в разработке
    `);
  });
}

startServer().catch((error) => {
  const errorMessage = error instanceof Error ? error.message : 'Unknown error';
  console.error('💥 Ошибка запуска:', errorMessage);
  process.exit(1);
});
