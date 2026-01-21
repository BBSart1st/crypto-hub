import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { encryptionService } from './encryption.service';
import { walletService } from './wallet.service';

export class AuthService {
  private prisma: PrismaClient;
  private jwtSecret: string;
  private jwtExpiresIn: string;

  constructor() {
    this.prisma = new PrismaClient();
    this.jwtSecret = process.env.JWT_SECRET!;
    this.jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';
  }

  // Регистрация пользователя
  async register(userData: {
    email: string;
    password: string;
    accountType: 'INDIVIDUAL' | 'BUSINESS';
    fullName?: string;
    phone?: string;
    companyName?: string;
    inn?: string;
    accountNumber?: string;
    bik?: string;
    kpp?: string;
  }): Promise<{
    user: any;
    token: string;
    wallet: {
      address: string;
    };
  }> {
    try {
      // Проверка существования пользователя
      const existingUser = await this.prisma.user.findUnique({
        where: { email: userData.email },
      });

      if (existingUser) {
        throw new Error('User with this email already exists');
      }

      // Хеширование пароля
      const passwordHash = await bcrypt.hash(userData.password, 12);

      // Транзакция для создания пользователя и кошелька
      const result = await this.prisma.$transaction(async (prisma) => {
        // Создание пользователя
        const user = await prisma.user.create({
          data: {
            email: userData.email,
            passwordHash,
            accountType: userData.accountType,
            fullName: userData.fullName,
            phone: userData.phone,
          },
        });

        // Создание бизнес аккаунта если нужно
        if (userData.accountType === 'BUSINESS' && userData.companyName) {
          const encryptedBankDetails = encryptionService.encryptBankDetails({
            accountNumber: userData.accountNumber!,
            bik: userData.bik!,
            inn: userData.inn!,
            kpp: userData.kpp,
          });

          await prisma.businessAccount.create({
            data: {
              userId: user.id,
              companyName: userData.companyName,
              inn: userData.inn!,
              kpp: userData.kpp,
              accountNumber: encryptedBankDetails,
              bik: userData.bik!,
              bankName: 'Default Bank',
            },
          });
        }

        // Создание кошелька
        const walletData = await walletService.createWalletForUser(
          user.id,
          userData.password
        );

        return { user, walletData };
      });

      // Генерация JWT токена
      const token = this.generateToken(result.user.id, result.user.email);

      return {
        user: {
          id: result.user.id,
          email: result.user.email,
          accountType: result.user.accountType,
          fullName: result.user.fullName,
          phone: result.user.phone,
        },
        token,
        wallet: {
          address: result.walletData.address,
        },
      };
    } catch (error) {
      console.error('Registration error:', error);
      throw error;
    }
  }

  // Вход пользователя
  async login(email: string, password: string): Promise<{
    user: any;
    token: string;
    wallet: {
      address: string;
    };
  }> {
    try {
      // Поиск пользователя
      const user = await this.prisma.user.findUnique({
        where: { email },
        include: {
          wallet: true,
          businessAccount: true,
        },
      });

      if (!user) {
        throw new Error('Invalid credentials');
      }

      // Проверка пароля
      const isValidPassword = await bcrypt.compare(password, user.passwordHash);
      
      if (!isValidPassword) {
        throw new Error('Invalid credentials');
      }

      // Генерация токена
      const token = this.generateToken(user.id, user.email);

      // Получение данных кошелька
      let walletAddress = '';
      if (user.wallet) {
        walletAddress = user.wallet.address;
      }

      // Формирование ответа
      const userResponse: any = {
        id: user.id,
        email: user.email,
        accountType: user.accountType,
        fullName: user.fullName,
        phone: user.phone,
      };

      // Добавляем бизнес данные если есть
      if (user.businessAccount) {
        userResponse.businessAccount = {
          companyName: user.businessAccount.companyName,
          inn: user.businessAccount.inn,
        };
      }

      return {
        user: userResponse,
        token,
        wallet: {
          address: walletAddress,
        },
      };
    } catch (error) {
      console.error('Login error:', error);
      throw error;
    }
  }

  // Вход через кошелек
  async walletLogin(address: string, signature: string): Promise<{
    user: any;
    token: string;
  }> {
    try {
      // Поиск пользователя по адресу кошелька
      const wallet = await this.prisma.wallet.findUnique({
        where: { address: address.toLowerCase() },
        include: {
          user: {
            include: {
              businessAccount: true,
            },
          },
        },
      });

      if (!wallet) {
        throw new Error('Wallet not registered');
      }

      // Проверка подписи (в реальном приложении нужна более сложная логика)
      const message = `Login to DeFi Platform: ${Date.now()}`;
      
      try {
        const recoveredAddress = walletService.verifyMessage(message, signature);
        
        if (recoveredAddress.toLowerCase() !== address.toLowerCase()) {
          throw new Error('Invalid signature');
        }
      } catch (error) {
        throw new Error('Signature verification failed');
      }

      // Генерация токена
      const token = this.generateToken(wallet.user.id, wallet.user.email);

      // Формирование ответа
      const userResponse: any = {
        id: wallet.user.id,
        email: wallet.user.email,
        accountType: wallet.user.accountType,
        fullName: wallet.user.fullName,
        phone: wallet.user.phone,
        walletAddress: wallet.address,
      };

      // Добавляем бизнес данные если есть
      if (wallet.user.businessAccount) {
        userResponse.businessAccount = {
          companyName: wallet.user.businessAccount.companyName,
          inn: wallet.user.businessAccount.inn,
        };
      }

      return {
        user: userResponse,
        token,
      };
    } catch (error) {
      console.error('Wallet login error:', error);
      throw error;
    }
  }

  // Валидация JWT токена
  verifyToken(token: string): { userId: string; email: string } {
    try {
      const decoded = jwt.verify(token, this.jwtSecret) as { userId: string; email: string };
      return decoded;
    } catch (error) {
      throw new Error('Invalid token');
    }
  }

  // Обновление профиля
  async updateProfile(
    userId: string,
    updateData: {
      fullName?: string;
      phone?: string;
    }
  ): Promise<any> {
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: updateData,
      });

      return {
        id: user.id,
        email: user.email,
        accountType: user.accountType,
        fullName: user.fullName,
        phone: user.phone,
      };
    } catch (error) {
      console.error('Update profile error:', error);
      throw error;
    }
  }

  // Изменение пароля
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
      });

      if (!user) {
        throw new Error('User not found');
      }

      // Проверка текущего пароля
      const isValidPassword = await bcrypt.compare(currentPassword, user.passwordHash);
      
      if (!isValidPassword) {
        throw new Error('Current password is incorrect');
      }

      // Хеширование нового пароля
      const newPasswordHash = await bcrypt.hash(newPassword, 12);

      // Обновление пароля
      await this.prisma.user.update({
        where: { id: userId },
        data: { passwordHash: newPasswordHash },
      });
    } catch (error) {
      console.error('Change password error:', error);
      throw error;
    }
  }

  // Сброс пароля (инициализация)
  async initiatePasswordReset(email: string): Promise<{ resetToken: string }> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { email },
      });

      if (!user) {
        // Для безопасности не раскрываем, существует ли пользователь
        return { resetToken: 'dummy-token' };
      }

      // Генерация токена сброса
      const resetToken = jwt.sign(
        { userId: user.id, email: user.email, type: 'password_reset' },
        this.jwtSecret,
        { expiresIn: '1h' }
      );

      // Здесь можно отправить email с ссылкой для сброса
      // await this.sendResetEmail(user.email, resetToken);

      return { resetToken };
    } catch (error) {
      console.error('Initiate password reset error:', error);
      throw error;
    }
  }

  // Завершение сброса пароля
  async completePasswordReset(resetToken: string, newPassword: string): Promise<void> {
    try {
      // Верификация токена
      const decoded = jwt.verify(resetToken, this.jwtSecret) as {
        userId: string;
        email: string;
        type: string;
      };

      if (decoded.type !== 'password_reset') {
        throw new Error('Invalid reset token');
      }

      // Хеширование нового пароля
      const newPasswordHash = await bcrypt.hash(newPassword, 12);

      // Обновление пароля
      await this.prisma.user.update({
        where: { id: decoded.userId },
        data: { passwordHash: newPasswordHash },
      });
    } catch (error) {
      console.error('Complete password reset error:', error);
      throw error;
    }
  }

  // Получение профиля пользователя
  async getUserProfile(userId: string): Promise<any> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        include: {
          wallet: true,
          businessAccount: true,
          card: true,
        },
      });

      if (!user) {
        throw new Error('User not found');
      }

      const userResponse: any = {
        id: user.id,
        email: user.email,
        accountType: user.accountType,
        fullName: user.fullName,
        phone: user.phone,
        createdAt: user.createdAt,
        walletAddress: user.wallet?.address,
      };

      // Добавляем бизнес данные если есть
      if (user.businessAccount) {
        userResponse.businessAccount = {
          companyName: user.businessAccount.companyName,
          inn: user.businessAccount.inn,
          bankName: user.businessAccount.bankName,
        };
      }

      // Добавляем данные карты если есть (без полного номера)
      if (user.card) {
        userResponse.card = {
          cardholderName: user.card.cardholderName,
          bankName: user.card.bankName,
          isDefault: user.card.isDefault,
        };
      }

      return userResponse;
    } catch (error) {
      console.error('Get user profile error:', error);
      throw error;
    }
  }

  // Добавление банковской карты
  async addCard(
    userId: string,
    cardData: {
      cardNumber: string;
      cardholderName: string;
      expiryMonth: string;
      expiryYear: string;
      bankName?: string;
    }
  ): Promise<void> {
    try {
      // Проверяем, есть ли уже карта у пользователя
      const existingCard = await this.prisma.card.findUnique({
        where: { userId },
      });

      // Шифруем номер карты
      const encryptedCardNumber = encryptionService.encryptCardNumber(cardData.cardNumber);

      if (existingCard) {
        // Обновляем существующую карту
        await this.prisma.card.update({
          where: { userId },
          data: {
            encryptedNumber: encryptedCardNumber,
            cardholderName: cardData.cardholderName,
            expiryMonth: cardData.expiryMonth,
            expiryYear: cardData.expiryYear,
            bankName: cardData.bankName,
          },
        });
      } else {
        // Создаем новую карту
        await this.prisma.card.create({
          data: {
            userId,
            encryptedNumber: encryptedCardNumber,
            cardholderName: cardData.cardholderName,
            expiryMonth: cardData.expiryMonth,
            expiryYear: cardData.expiryYear,
            bankName: cardData.bankName,
            isDefault: true,
          },
        });
      }
    } catch (error) {
      console.error('Add card error:', error);
      throw error;
    }
  }

  // Добавление бизнес аккаунта
  async addBusinessAccount(
    userId: string,
    businessData: {
      companyName: string;
      inn: string;
      accountNumber: string;
      bik: string;
      kpp?: string;
      bankName?: string;
    }
  ): Promise<void> {
    try {
      // Шифруем банковские реквизиты
      const encryptedBankDetails = encryptionService.encryptBankDetails({
        accountNumber: businessData.accountNumber,
        bik: businessData.bik,
        inn: businessData.inn,
        kpp: businessData.kpp,
      });

      await this.prisma.businessAccount.create({
        data: {
          userId,
          companyName: businessData.companyName,
          inn: businessData.inn,
          kpp: businessData.kpp,
          accountNumber: encryptedBankDetails,
          bik: businessData.bik,
          bankName: businessData.bankName || 'Default Bank',
        },
      });

      // Обновляем тип аккаунта пользователя
      await this.prisma.user.update({
        where: { id: userId },
        data: { accountType: 'BUSINESS' },
      });
    } catch (error) {
      console.error('Add business account error:', error);
      throw error;
    }
  }

  // Генерация API ключа для партнера
  async generateApiKey(
    userId: string,
    partnerName: string,
    rateLimit: number = 100
  ): Promise<{ apiKey: string }> {
    try {
      // Генерация ключа
      const apiKey = encryptionService.generateApiKey();
      const keyHash = encryptionService.hashApiKey(apiKey);

      // Сохранение в БД
      await this.prisma.partnerApiKey.create({
        data: {
          userId,
          partnerName,
          keyHash,
          rateLimit,
          expiresAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), // 1 год
        },
      });

      return { apiKey };
    } catch (error) {
      console.error('Generate API key error:', error);
      throw error;
    }
  }

  // Валидация API ключа партнера
  async validateApiKey(apiKey: string): Promise<{
    isValid: boolean;
    userId?: string;
    partnerName?: string;
    rateLimit?: number;
  }> {
    try {
      const keyHash = encryptionService.hashApiKey(apiKey);
      
      const apiKeyRecord = await this.prisma.partnerApiKey.findUnique({
        where: { keyHash },
        include: { user: true },
      });

      if (!apiKeyRecord) {
        return { isValid: false };
      }

      // Проверка активности и срока действия
      if (!apiKeyRecord.isActive) {
        return { isValid: false };
      }

      if (apiKeyRecord.expiresAt && apiKeyRecord.expiresAt < new Date()) {
        return { isValid: false };
      }

      // Обновляем время последнего использования
      await this.prisma.partnerApiKey.update({
        where: { id: apiKeyRecord.id },
        data: { lastUsed: new Date() },
      });

      return {
        isValid: true,
        userId: apiKeyRecord.userId,
        partnerName: apiKeyRecord.partnerName,
        rateLimit: apiKeyRecord.rateLimit,
      };
    } catch (error) {
      console.error('Validate API key error:', error);
      return { isValid: false };
    }
  }

  // Выход (инвалидация токена на клиенте)
  async logout(userId: string): Promise<void> {
    // В JWT без сохранения состояния на сервере нет необходимости делать что-то здесь
    // Но можно добавить логику для blacklist токенов если нужно
    console.log(`User ${userId} logged out`);
  }

  // Приватный метод генерации JWT
  private generateToken(userId: string, email: string): string {
    return jwt.sign(
      { userId, email },
      this.jwtSecret,
      { expiresIn: this.jwtExpiresIn }
    );
  }

  // Получение статистики пользователя
  async getUserStats(userId: string): Promise<{
    totalTransactions: number;
    totalSwapVolume: string;
    totalDeposits: string;
    totalBorrows: string;
    activeLoans: number;
  }> {
    try {
      const [
        totalTransactions,
        swapVolume,
        depositVolume,
        borrowVolume,
        activeLoans,
      ] = await Promise.all([
        this.prisma.transaction.count({
          where: { userId, status: 'COMPLETED' },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            type: 'SWAP',
            status: 'COMPLETED',
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            type: 'DEPOSIT',
            status: 'COMPLETED',
          },
          _sum: { amount: true },
        }),
        this.prisma.transaction.aggregate({
          where: {
            userId,
            type: 'BORROW',
            status: 'COMPLETED',
          },
          _sum: { amount: true },
        }),
        this.prisma.aavePosition.count({
          where: {
            userId,
            borrowedAmount: { gt: 0 },
          },
        }),
      ]);

      return {
        totalTransactions,
        totalSwapVolume: swapVolume._sum.amount?.toString() || '0',
        totalDeposits: depositVolume._sum.amount?.toString() || '0',
        totalBorrows: borrowVolume._sum.amount?.toString() || '0',
        activeLoans,
      };
    } catch (error) {
      console.error('Get user stats error:', error);
      throw error;
    }
  }
}

// Singleton instance
export const authService = new AuthService();
