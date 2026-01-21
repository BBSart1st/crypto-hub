import Redis from 'ioredis';
import { createClient } from 'redis';

export class RedisConfig {
  private static instance: RedisConfig;
  private redisClient: Redis;
  private redisClientNew: ReturnType<typeof createClient>;

  private constructor() {
    // URL Redis с Railway (нужно будет добавить в .env)
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    
    // Старый клиент для Bull queue
    this.redisClient = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      retryStrategy: (times) => {
        const delay = Math.min(times * 50, 2000);
        return delay;
      },
    });

    // Новый клиент для кэширования
    this.redisClientNew = createClient({
      url: redisUrl,
    });

    this.setupEventListeners();
  }

  static getInstance(): RedisConfig {
    if (!RedisConfig.instance) {
      RedisConfig.instance = new RedisConfig();
    }
    return RedisConfig.instance;
  }

  private setupEventListeners(): void {
    this.redisClient.on('connect', () => {
      console.log('✅ Redis (ioredis) подключен');
    });

    this.redisClient.on('error', (err) => {
      console.error('❌ Redis (ioredis) ошибка:', err);
    });

    this.redisClientNew.on('connect', () => {
      console.log('✅ Redis (node-redis) подключен');
    });

    this.redisClientNew.on('error', (err) => {
      console.error('❌ Redis (node-redis) ошибка:', err);
    });
  }

  async connect(): Promise<void> {
    try {
      await this.redisClientNew.connect();
    } catch (error) {
      console.error('Failed to connect to Redis:', error);
    }
  }

  getRedisClient(): Redis {
    return this.redisClient;
  }

  getRedisClientNew() {
    return this.redisClientNew;
  }

  async disconnect(): Promise<void> {
    try {
      await this.redisClient.quit();
      await this.redisClientNew.quit();
      console.log('Redis клиенты отключены');
    } catch (error) {
      console.error('Error disconnecting Redis:', error);
    }
  }

  // Проверка подключения
  async ping(): Promise<boolean> {
    try {
      const result = await this.redisClient.ping();
      return result === 'PONG';
    } catch (error) {
      return false;
    }
  }

  // Получение информации о Redis
  async getInfo(): Promise<any> {
    try {
      const info = await this.redisClient.info();
      const lines = info.split('\r\n');
      const result: any = {};
      
      lines.forEach(line => {
        const [key, value] = line.split(':');
        if (key && value) {
          result[key] = value;
        }
      });
      
      return result;
    } catch (error) {
      return { error: error.message };
    }
  }
}

export const redisConfig = RedisConfig.getInstance();
