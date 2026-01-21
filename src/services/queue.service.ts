import Queue from 'bull';
import { redisConfig } from '../config/redis';
import { createBullBoard } from '@bull-board/api';
import { BullAdapter } from '@bull-board/api/bullAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { PrismaClient } from '@prisma/client';

// Типы заданий
export enum JobType {
  PROCESS_SWAP = 'process_swap',
  PROCESS_DEPOSIT = 'process_deposit',
  PROCESS_WITHDRAWAL = 'process_withdrawal',
  PROCESS_BORROW = 'process_borrow',
  PROCESS_REPAY = 'process_repay',
  SYNC_TRANSACTION_STATUS = 'sync_transaction_status',
  SEND_NOTIFICATION = 'send_notification',
  UPDATE_PRICES = 'update_prices',
  CLEANUP_OLD_DATA = 'cleanup_old_data',
}

export class QueueService {
  private queues: Map<JobType, Queue.Queue>;
  private prisma: PrismaClient;
  private serverAdapter: ExpressAdapter;

  constructor() {
    this.queues = new Map();
    this.prisma = new PrismaClient();
    this.serverAdapter = new ExpressAdapter();
    this.serverAdapter.setBasePath('/admin/queues');
    
    this.initializeQueues();
    this.setupBullBoard();
  }

  private initializeQueues(): void {
    // Инициализация всех очередей
    Object.values(JobType).forEach(jobType => {
      const queue = new Queue(jobType, {
        redis: {
          host: process.env.REDIS_HOST || 'localhost',
          port: parseInt(process.env.REDIS_PORT || '6379'),
          password: process.env.REDIS_PASSWORD,
        },
        defaultJobOptions: {
          removeOnComplete: 100, // Хранить 100 завершенных заданий
          removeOnFail: 1000, // Хранить 1000 неудачных заданий
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 1000,
          },
        },
      });

      // Обработчики событий
      queue.on('completed', (job) => {
        console.log(`✅ Job ${job.id} completed: ${job.name}`);
      });

      queue.on('failed', (job, err) => {
        console.error(`❌ Job ${job?.id} failed: ${job?.name}`, err);
      });

      queue.on('stalled', (job) => {
        console.warn(`⚠️ Job ${job.id} stalled: ${job.name}`);
      });

      this.queues.set(jobType as JobType, queue);
    });

    // Настройка обработчиков заданий
    this.setupJobProcessors();
  }

  private setupBullBoard(): void {
    const bullAdapters = Array.from(this.queues.values()).map(
      queue => new BullAdapter(queue)
    );
    
    createBullBoard({
      queues: bullAdapters,
      serverAdapter: this.serverAdapter,
    });
  }

  private setupJobProcessors(): void {
    // Обработчик для свопов
    const swapQueue = this.queues.get(JobType.PROCESS_SWAP);
    if (swapQueue) {
      swapQueue.process(async (job) => {
        const { userId, fromToken, toToken, amount, slippage } = job.data;
        
        // Здесь будет логика обработки свопа
        // Пока просто логируем
        console.log('Processing swap:', { userId, fromToken, toToken, amount });
        
        return { status: 'processing', jobId: job.id };
      });
    }

    // Обработчик для синхронизации статуса транзакций
    const syncQueue = this.queues.get(JobType.SYNC_TRANSACTION_STATUS);
    if (syncQueue) {
      syncQueue.process(async (job) => {
        const { txHash } = job.data;
        
        // Проверяем статус транзакции в блокчейне
        // и обновляем в базе данных
        
        return { status: 'synced', txHash };
      });
    }

    // Обработчик для обновления цен
    const priceQueue = this.queues.get(JobType.UPDATE_PRICES);
    if (priceQueue) {
      priceQueue.process(async () => {
        // Обновляем цены токенов
        // Можно интегрировать с CoinGecko, Binance и т.д.
        
        return { updated: new Date().toISOString() };
      });
    }
  }

  // Добавление задания в очередь
  async addJob(
    type: JobType,
    data: any,
    options?: Queue.JobOptions
  ): Promise<Queue.Job> {
    const queue = this.queues.get(type);
    
    if (!queue) {
      throw new Error(`Queue ${type} not found`);
    }

    const job = await queue.add(data, options);
    console.log(`📨 Job added: ${type} - ${job.id}`);
    
    return job;
  }

  // Получение статуса задания
  async getJobStatus(type: JobType, jobId: string): Promise<any> {
    const queue = this.queues.get(type);
    
    if (!queue) {
      throw new Error(`Queue ${type} not found`);
    }

    const job = await queue.getJob(jobId);
    
    if (!job) {
      return { error: 'Job not found' };
    }

    const state = await job.getState();
    
    return {
      id: job.id,
      name: job.name,
      state,
      progress: job.progress(),
      data: job.data,
      failedReason: job.failedReason,
      timestamp: job.timestamp,
      processedOn: job.processedOn,
      finishedOn: job.finishedOn,
    };
  }

  // Пауза очереди
  async pauseQueue(type: JobType): Promise<void> {
    const queue = this.queues.get(type);
    
    if (queue) {
      await queue.pause();
      console.log(`⏸️ Queue ${type} paused`);
    }
  }

  // Возобновление очереди
  async resumeQueue(type: JobType): Promise<void> {
    const queue = this.queues.get(type);
    
    if (queue) {
      await queue.resume();
      console.log(`▶️ Queue ${type} resumed`);
    }
  }

  // Очистка очереди
  async cleanQueue(
    type: JobType,
    grace: number = 1000,
    status: Queue.JobStatusClean = 'completed'
  ): Promise<void> {
    const queue = this.queues.get(type);
    
    if (queue) {
      await queue.clean(grace, status);
      console.log(`🧹 Queue ${type} cleaned (${status})`);
    }
  }

  // Получение статистики очереди
  async getQueueStats(type: JobType): Promise<any> {
    const queue = this.queues.get(type);
    
    if (!queue) {
      return { error: 'Queue not found' };
    }

    const [
      waiting,
      active,
      completed,
      failed,
      delayed,
    ] = await Promise.all([
      queue.getWaitingCount(),
      queue.getActiveCount(),
      queue.getCompletedCount(),
      queue.getFailedCount(),
      queue.getDelayedCount(),
    ]);

    return {
      waiting,
      active,
      completed,
      failed,
      delayed,
      total: waiting + active + completed + failed + delayed,
    };
  }

  // Получение всех заданий
  async getQueueJobs(
    type: JobType,
    status: Queue.JobStatus,
    start: number = 0,
    end: number = 20
  ): Promise<any[]> {
    const queue = this.queues.get(type);
    
    if (!queue) {
      return [];
    }

    let jobs: Queue.Job[];
    
    switch (status) {
      case 'waiting':
        jobs = await queue.getWaiting(start, end);
        break;
      case 'active':
        jobs = await queue.getActive(start, end);
        break;
      case 'completed':
        jobs = await queue.getCompleted(start, end);
        break;
      case 'failed':
        jobs = await queue.getFailed(start, end);
        break;
      case 'delayed':
        jobs = await queue.getDelayed(start, end);
        break;
      default:
        jobs = [];
    }

    return jobs.map(job => ({
      id: job.id,
      name: job.name,
      data: job.data,
      progress: job.progress(),
      timestamp: job.timestamp,
    }));
  }

  // Получение серверного адаптера для Bull Board
  getServerAdapter(): ExpressAdapter {
    return this.serverAdapter;
  }

  // Планирование повторяющихся заданий
  async scheduleRecurringJobs(): Promise<void> {
    // Обновление цен каждые 30 секунд
    const priceQueue = this.queues.get(JobType.UPDATE_PRICES);
    if (priceQueue) {
      await priceQueue.add(
        {},
        {
          repeat: { cron: '*/30 * * * * *' }, // Каждые 30 секунд
          jobId: 'price_update',
        }
      );
    }

    // Синхронизация статуса транзакций каждую минуту
    const syncQueue = this.queues.get(JobType.SYNC_TRANSACTION_STATUS);
    if (syncQueue) {
      await syncQueue.add(
        {},
        {
          repeat: { cron: '* * * * *' }, // Каждую минуту
          jobId: 'transaction_sync',
        }
      );
    }

    // Очистка старых данных каждый день в 3:00
    const cleanupQueue = this.queues.get(JobType.CLEANUP_OLD_DATA);
    if (cleanupQueue) {
      await cleanupQueue.add(
        {},
        {
          repeat: { cron: '0 3 * * *' }, // Каждый день в 3:00
          jobId: 'daily_cleanup',
        }
      );
    }

    console.log('📅 Recurring jobs scheduled');
  }

  // Глобальная статистика всех очередей
  async getAllStats(): Promise<Record<string, any>> {
    const stats: Record<string, any> = {};
    
    for (const [type, queue] of this.queues.entries()) {
      stats[type] = await this.getQueueStats(type);
    }
    
    return stats;
  }

  // Удаление задания
  async removeJob(type: JobType, jobId: string): Promise<void> {
    const queue = this.queues.get(type);
    
    if (queue) {
      const job = await queue.getJob(jobId);
      
      if (job) {
        await job.remove();
        console.log(`🗑️ Job removed: ${type} - ${jobId}`);
      }
    }
  }

  // Полная остановка всех очередей
  async shutdown(): Promise<void> {
    console.log('🛑 Shutting down queues...');
    
    for (const [type, queue] of this.queues.entries()) {
      await queue.close();
      console.log(`✅ Queue ${type} closed`);
    }
  }
}

export const queueService = new QueueService();
