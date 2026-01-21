import { redisConfig } from '../config/redis';

export class CacheService {
  private client = redisConfig.getRedisClientNew();
  private defaultTTL = 3600; // 1 час в секундах

  // Получение значения по ключу
  async get<T>(key: string): Promise<T | null> {
    try {
      const value = await this.client.get(key);
      if (value) {
        return JSON.parse(value);
      }
      return null;
    } catch (error) {
      console.error('Cache get error:', error);
      return null;
    }
  }

  // Сохранение значения
  async set(key: string, value: any, ttl?: number): Promise<void> {
    try {
      const stringValue = JSON.stringify(value);
      const expireTime = ttl || this.defaultTTL;
      
      await this.client.setEx(key, expireTime, stringValue);
    } catch (error) {
      console.error('Cache set error:', error);
    }
  }

  // Удаление значения
  async delete(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (error) {
      console.error('Cache delete error:', error);
    }
  }

  // Проверка существования ключа
  async exists(key: string): Promise<boolean> {
    try {
      const result = await this.client.exists(key);
      return result === 1;
    } catch (error) {
      console.error('Cache exists error:', error);
      return false;
    }
  }

  // Увеличение значения (для счетчиков)
  async increment(key: string, by = 1): Promise<number> {
    try {
      return await this.client.incrBy(key, by);
    } catch (error) {
      console.error('Cache increment error:', error);
      return 0;
    }
  }

  // Уменьшение значения
  async decrement(key: string, by = 1): Promise<number> {
    try {
      return await this.client.decrBy(key, by);
    } catch (error) {
      console.error('Cache decrement error:', error);
      return 0;
    }
  }

  // Получение всех ключей по шаблону
  async keys(pattern: string): Promise<string[]> {
    try {
      return await this.client.keys(pattern);
    } catch (error) {
      console.error('Cache keys error:', error);
      return [];
    }
  }

  // Очистка всех данных
  async flushAll(): Promise<void> {
    try {
      await this.client.flushAll();
    } catch (error) {
      console.error('Cache flush error:', error);
    }
  }

  // Получение TTL ключа
  async ttl(key: string): Promise<number> {
    try {
      return await this.client.ttl(key);
    } catch (error) {
      console.error('Cache TTL error:', error);
      return -2;
    }
  }

  // Установка TTL для ключа
  async expire(key: string, ttl: number): Promise<boolean> {
    try {
      return await this.client.expire(key, ttl);
    } catch (error) {
      console.error('Cache expire error:', error);
      return false;
    }
  }

  // Создание хэша
  async hset(key: string, field: string, value: any): Promise<void> {
    try {
      const stringValue = JSON.stringify(value);
      await this.client.hSet(key, field, stringValue);
    } catch (error) {
      console.error('Cache hset error:', error);
    }
  }

  // Получение значения из хэша
  async hget<T>(key: string, field: string): Promise<T | null> {
    try {
      const value = await this.client.hGet(key, field);
      if (value) {
        return JSON.parse(value);
      }
      return null;
    } catch (error) {
      console.error('Cache hget error:', error);
      return null;
    }
  }

  // Получение всех полей хэша
  async hgetall(key: string): Promise<Record<string, any>> {
    try {
      const result = await this.client.hGetAll(key);
      const parsedResult: Record<string, any> = {};
      
      for (const [field, value] of Object.entries(result)) {
        try {
          parsedResult[field] = JSON.parse(value);
        } catch {
          parsedResult[field] = value;
        }
      }
      
      return parsedResult;
    } catch (error) {
      console.error('Cache hgetall error:', error);
      return {};
    }
  }

  // Удаление поля из хэша
  async hdel(key: string, field: string): Promise<void> {
    try {
      await this.client.hDel(key, field);
    } catch (error) {
      console.error('Cache hdel error:', error);
    }
  }

  // Добавление в список
  async lpush(key: string, value: any): Promise<void> {
    try {
      const stringValue = JSON.stringify(value);
      await this.client.lPush(key, stringValue);
    } catch (error) {
      console.error('Cache lpush error:', error);
    }
  }

  // Получение из списка
  async lrange<T>(key: string, start: number, stop: number): Promise<T[]> {
    try {
      const values = await this.client.lRange(key, start, stop);
      return values.map(v => JSON.parse(v));
    } catch (error) {
      console.error('Cache lrange error:', error);
      return [];
    }
  }

  // Блокировка с использованием Redlock паттерна
  async lock(key: string, ttl: number = 5000): Promise<string | null> {
    try {
      const lockId = `lock:${key}:${Date.now()}`;
      const result = await this.client.set(lockId, 'locked', {
        NX: true,
        EX: ttl / 1000,
      });
      
      return result ? lockId : null;
    } catch (error) {
      console.error('Cache lock error:', error);
      return null;
    }
  }

  // Разблокировка
  async unlock(lockId: string): Promise<void> {
    try {
      await this.client.del(lockId);
    } catch (error) {
      console.error('Cache unlock error:', error);
    }
  }

  // Кэширование с функцией-генератором
  async cacheWithFallback<T>(
    key: string,
    fallback: () => Promise<T>,
    ttl?: number
  ): Promise<T> {
    try {
      // Пытаемся получить из кэша
      const cached = await this.get<T>(key);
      if (cached !== null) {
        return cached;
      }
      
      // Если нет в кэше, вызываем fallback
      const freshData = await fallback();
      
      // Сохраняем в кэш
      await this.set(key, freshData, ttl);
      
      return freshData;
    } catch (error) {
      console.error('Cache with fallback error:', error);
      // Если кэш не работает, возвращаем fallback
      return await fallback();
    }
  }

  // Получение статистики кэша
  async getStats(): Promise<{
    totalKeys: number;
    memoryUsage: any;
    hitRate?: number;
  }> {
    try {
      const [keysCount, info] = await Promise.all([
        this.client.dbSize(),
        this.client.info('memory'),
      ]);
      
      const memoryInfo: any = {};
      info.split('\r\n').forEach(line => {
        const [key, value] = line.split(':');
        if (key && value) {
          memoryInfo[key] = value;
        }
      });
      
      return {
        totalKeys: keysCount,
        memoryUsage: memoryInfo,
      };
    } catch (error) {
      console.error('Cache stats error:', error);
      return {
        totalKeys: 0,
        memoryUsage: {},
      };
    }
  }

  // Кэширование промиса (для предотвращения dog-pile эффекта)
  async cachePromise<T>(
    key: string,
    promiseFactory: () => Promise<T>,
    ttl?: number
  ): Promise<T> {
    const inProgressKey = `${key}:in_progress`;
    
    // Проверяем, выполняется ли уже запрос
    const isInProgress = await this.exists(inProgressKey);
    
    if (isInProgress) {
      // Ждем завершения существующего запроса
      await new Promise(resolve => setTimeout(resolve, 100));
      const cached = await this.get<T>(key);
      
      if (cached !== null) {
        return cached;
      }
    }
    
    // Устанавливаем флаг "в процессе"
    await this.set(inProgressKey, true, 30);
    
    try {
      const result = await promiseFactory();
      await this.set(key, result, ttl);
      return result;
    } finally {
      // Удаляем флаг "в процессе"
      await this.delete(inProgressKey);
    }
  }

  // Удаление по шаблону
  async deletePattern(pattern: string): Promise<number> {
    try {
      const keys = await this.keys(pattern);
      if (keys.length > 0) {
        await this.client.del(keys);
        return keys.length;
      }
      return 0;
    } catch (error) {
      console.error('Delete pattern error:', error);
      return 0;
    }
  }
}

export const cacheService = new CacheService();
