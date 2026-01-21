import { Router } from 'express';
import { WalletController } from '../controllers/wallet.controller';
import { authenticate } from '../middleware/auth';
import { userRateLimiter } from '../middleware/rateLimit';

const router = Router();

// Все роуты требуют аутентификации
router.use(authenticate);
router.use(userRateLimiter);

// Баланс кошелька
router.get('/balance', WalletController.getBalance);

// История транзакций
router.get('/transactions', WalletController.getTransactionHistory);

// Публичные роуты (не требуют аутентификации)
router.get('/gas-info', WalletController.getGasInfo);
router.get('/network-info', WalletController.getNetworkInfo);
router.get('/validate-address/:address', WalletController.validateAddress);

export default router;
