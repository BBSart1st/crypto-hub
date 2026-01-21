import { Request, Response } from 'express';
import { walletService } from '../services/wallet.service';
import { AuthRequest } from '../middleware/auth';

export class WalletController {
  // Получение баланса кошелька
  static async getBalance(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.userId!;
      
      const balance = await walletService.getWalletBalance(userId);
      
      res.status(200).json(balance);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Получение истории транзакций
  static async getTransactionHistory(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.userId!;
      const { limit = 50, offset = 0 } = req.query;
      
      const transactions = await walletService.getTransactionHistory(
        userId,
        Number(limit),
        Number(offset)
      );
      
      res.status(200).json(transactions);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Получение информации о газе
  static async getGasInfo(req: Request, res: Response): Promise<void> {
    try {
      const gasInfo = await walletService.getGasPrice();
      
      res.status(200).json(gasInfo);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Проверка адреса
  static async validateAddress(req: Request, res: Response): Promise<void> {
    try {
      const { address } = req.params;
      
      const isValid = walletService.isValidAddress(address);
      
      res.status(200).json({ address, isValid });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Получение информации о сети
  static async getNetworkInfo(req: Request, res: Response): Promise<void> {
    try {
      const networkInfo = await walletService.getNetworkInfo();
      
      res.status(200).json(networkInfo);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }
}
