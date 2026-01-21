import { Request, Response } from 'express';
import { authService } from '../services/auth.service';
import { AuthRequest } from '../middleware/auth';

export class AuthController {
  // Регистрация
  static async register(req: Request, res: Response): Promise<void> {
    try {
      const { email, password, accountType, ...rest } = req.body;
      
      const result = await authService.register({
        email,
        password,
        accountType,
        ...rest,
      });
      
      res.status(201).json(result);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Логин
  static async login(req: Request, res: Response): Promise<void> {
    try {
      const { email, password } = req.body;
      
      const result = await authService.login(email, password);
      
      res.status(200).json(result);
    } catch (error: any) {
      res.status(401).json({ error: error.message });
    }
  }

  // Логин через кошелек
  static async walletLogin(req: Request, res: Response): Promise<void> {
    try {
      const { address, signature } = req.body;
      
      const result = await authService.walletLogin(address, signature);
      
      res.status(200).json(result);
    } catch (error: any) {
      res.status(401).json({ error: error.message });
    }
  }

  // Получение профиля
  static async getProfile(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.userId!;
      
      const profile = await authService.getUserProfile(userId);
      
      res.status(200).json(profile);
    } catch (error: any) {
      res.status(404).json({ error: error.message });
    }
  }

  // Обновление профиля
  static async updateProfile(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.userId!;
      const updateData = req.body;
      
      const updatedProfile = await authService.updateProfile(userId, updateData);
      
      res.status(200).json(updatedProfile);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Выход
  static async logout(req: AuthRequest, res: Response): Promise<void> {
    try {
      const userId = req.userId!;
      
      await authService.logout(userId);
      
      res.status(200).json({ message: 'Выход выполнен успешно' });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  }

  // Проверка токена
  static async verifyToken(req: Request, res: Response): Promise<void> {
    try {
      const token = req.headers.authorization?.split(' ')[1];
      
      if (!token) {
        res.status(401).json({ valid: false });
        return;
      }
      
      const decoded = authService.verifyToken(token);
      res.status(200).json({ valid: true, user: decoded });
    } catch (error: any) {
      res.status(401).json({ valid: false, error: error.message });
    }
  }
}
