import { ethers } from 'ethers';
import { 
  IPool,
  IPoolAddressesProvider,
} from '@aave/protocol-v3';
import { PrismaClient } from '@prisma/client';
import { walletService } from './wallet.service';

// Aave контракты
const AAVE_ADDRESSES = {
  POOL: process.env.AAVE_V3_POOL!,
  POOL_ADDRESSES_PROVIDER: '0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e',
  DATA_PROVIDER: process.env.AAVE_V3_DATA_PROVIDER!,
};

// Поддерживаемые токены в Aave
const AAVE_SUPPORTED_TOKENS: { [symbol: string]: string } = {
  'ETH': '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
  'USDT': '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  'USDC': '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
  'DAI': '0x6B175474E89094C44Da98b954EedeAC495271d0F',
  'WBTC': '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
};

export class LendingService {
  private prisma: PrismaClient;
  private provider: ethers.JsonRpcProvider;
  private poolContract: IPool;
  private dataProviderContract: ethers.Contract;

  constructor() {
    this.prisma = new PrismaClient();
    this.provider = new ethers.JsonRpcProvider(process.env.ETHEREUM_RPC_URL);
    
    // Инициализация контрактов Aave
    const poolAbi = require('@aave/protocol-v3/artifacts/contracts/protocol/pool/Pool.sol/Pool.json').abi;
    this.poolContract = new ethers.Contract(
      AAVE_ADDRESSES.POOL,
      poolAbi,
      this.provider
    ) as unknown as IPool;

    const dataProviderAbi = [
      'function getReserveData(address asset) view returns (tuple(uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint256, uint40))',
      'function getUserReserveData(address asset, address user) view returns (tuple(uint256, uint256, uint256, uint256, uint256, uint256, uint256, bool, uint256))',
    ];
    this.dataProviderContract = new ethers.Contract(
      AAVE_ADDRESSES.DATA_PROVIDER,
      dataProviderAbi,
      this.provider
    );
  }

  // Получение данных о резервах
  async getReserveData(token: string): Promise<{
    liquidityRate: number;    // APY для депозита
    variableBorrowRate: number; // APY для займа
    availableLiquidity: string;
    totalDebt: string;
    ltv: number; // Loan to Value
    liquidationThreshold: number;
    decimals: number;
    isActive: boolean;
  }> {
    try {
      const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
      
      if (!tokenAddress) {
        throw new Error('Unsupported token');
      }

      // Получение данных из Aave
      const reserveData = await this.dataProviderContract.getReserveData(tokenAddress);
      
      // Преобразование данных
      const liquidityRate = Number(reserveData[3]) / 1e27 * 100; // APY в процентах
      const variableBorrowRate = Number(reserveData[4]) / 1e27 * 100;
      const availableLiquidity = ethers.formatUnits(reserveData[0], token === 'WBTC' ? 8 : token === 'ETH' ? 18 : 6);
      const totalDebt = ethers.formatUnits(reserveData[1], token === 'WBTC' ? 8 : token === 'ETH' ? 18 : 6);
      const ltv = Number(reserveData[8]) / 10000; // В процентах
      const liquidationThreshold = Number(reserveData[9]) / 10000;
      const decimals = token === 'WBTC' ? 8 : token === 'ETH' ? 18 : 6;

      return {
        liquidityRate,
        variableBorrowRate,
        availableLiquidity,
        totalDebt,
        ltv,
        liquidationThreshold,
        decimals,
        isActive: Number(reserveData[7]) === 1,
      };
    } catch (error) {
      console.error('Error getting reserve data:', error);
      throw new Error('Failed to get reserve data');
    }
  }

  // Получение данных о пользователе
  async getUserReserveData(userId: string, token: string): Promise<{
    currentATokenBalance: string;
    currentVariableDebt: string;
    liquidityRate: number;
    variableBorrowRate: number;
    healthFactor: number;
    collateralEnabled: boolean;
  }> {
    try {
      const wallet = await walletService.getUserWallet(userId);
      
      if (!wallet) {
        throw new Error('Wallet not found');
      }

      const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
      
      if (!tokenAddress) {
        throw new Error('Unsupported token');
      }

      // Получение данных пользователя из Aave
      const userData = await this.dataProviderContract.getUserReserveData(
        tokenAddress,
        wallet.address
      );

      const reserveData = await this.getReserveData(token);

      // Расчет health factor
      let healthFactor = 0;
      if (Number(userData[1]) > 0) { // Если есть долг
        const totalCollateralETH = await this.getUserTotalCollateralETH(userId);
        const totalDebtETH = await this.getUserTotalDebtETH(userId);
        
        if (totalDebtETH > 0) {
          healthFactor = totalCollateralETH / totalDebtETH;
        }
      }

      return {
        currentATokenBalance: ethers.formatUnits(userData[0], reserveData.decimals),
        currentVariableDebt: ethers.formatUnits(userData[1], reserveData.decimals),
        liquidityRate: reserveData.liquidityRate,
        variableBorrowRate: reserveData.variableBorrowRate,
        healthFactor,
        collateralEnabled: Boolean(userData[7]),
      };
    } catch (error) {
      console.error('Error getting user reserve data:', error);
      throw new Error('Failed to get user reserve data');
    }
  }

  // Внесение депозита
  async deposit(
    userId: string,
    userPassword: string,
    token: string,
    amount: string
  ): Promise<{
    txHash: string;
    aTokenAmount: string;
    newHealthFactor: number;
  }> {
    const transaction = await this.prisma.$transaction(async (prisma) => {
      try {
        const signer = await walletService.getSigner(userId, userPassword);
        const userAddress = await signer.getAddress();
        
        const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
        
        if (!tokenAddress) {
          throw new Error('Unsupported token');
        }

        const reserveData = await this.getReserveData(token);
        const amountInWei = ethers.parseUnits(amount, reserveData.decimals);

        // Подготовка транзакции депозита
        const poolWithSigner = this.poolContract.connect(signer) as any;
        
        let tx: ethers.ContractTransaction;
        
        if (token === 'ETH') {
          // Для ETH используем специальный метод
          tx = await poolWithSigner.depositETH(
            userAddress, // onBehalfOf
            userAddress, // referralCode
            0, // referral code
            { value: amountInWei }
          );
        } else {
          // Для ERC20 токенов
          const erc20Abi = [
            'function approve(address spender, uint256 amount) returns (bool)',
            'function allowance(address owner, address spender) view returns (uint256)',
          ];
          
          const tokenContract = new ethers.Contract(tokenAddress, erc20Abi, signer);
          
          // Проверяем и устанавливаем allowance если нужно
          const allowance = await tokenContract.allowance(userAddress, AAVE_ADDRESSES.POOL);
          
          if (allowance < amountInWei) {
            const approveTx = await tokenContract.approve(AAVE_ADDRESSES.POOL, ethers.MaxUint256);
            await approveTx.wait();
          }
          
          // Выполняем депозит
          tx = await poolWithSigner.deposit(
            tokenAddress,
            amountInWei,
            userAddress, // onBehalfOf
            0 // referral code
          );
        }

        // Сохранение транзакции в БД
        const savedTransaction = await prisma.transaction.create({
          data: {
            userId,
            type: 'DEPOSIT',
            fromToken: token,
            toToken: `a${token}`,
            amount: amount,
            fee: '0',
            txHash: tx.hash,
            status: 'PENDING',
            metadata: {
              token,
              amount,
              action: 'deposit',
            },
          },
        });

        // Ожидание подтверждения
        const receipt = await tx.wait();
        
        if (receipt?.status === 1) {
          // Обновление позиции в Aave
          const userData = await this.getUserReserveData(userId, token);
          
          await prisma.aavePosition.upsert({
            where: {
              userId_token: {
                userId,
                token,
              },
            },
            update: {
              depositedAmount: amount,
              apy: reserveData.liquidityRate,
              healthFactor: userData.healthFactor,
              lastUpdated: new Date(),
            },
            create: {
              userId,
              token,
              depositedAmount: amount,
              apy: reserveData.liquidityRate,
              healthFactor: userData.healthFactor,
            },
          });

          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
            },
          });

          return {
            txHash: tx.hash,
            aTokenAmount: userData.currentATokenBalance,
            newHealthFactor: userData.healthFactor,
          };
        } else {
          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'FAILED',
              errorMessage: 'Transaction reverted',
            },
          });
          throw new Error('Transaction reverted');
        }

      } catch (error) {
        console.error('Error executing deposit:', error);
        throw error;
      }
    });

    return transaction;
  }

  // Получение займа
  async borrow(
    userId: string,
    userPassword: string,
    token: string,
    amount: string
  ): Promise<{
    txHash: string;
    borrowedAmount: string;
    newHealthFactor: number;
    variableBorrowRate: number;
  }> {
    const transaction = await this.prisma.$transaction(async (prisma) => {
      try {
        const signer = await walletService.getSigner(userId, userPassword);
        const userAddress = await signer.getAddress();
        
        const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
        
        if (!tokenAddress) {
          throw new Error('Unsupported token');
        }

        const reserveData = await this.getReserveData(token);
        const amountInWei = ethers.parseUnits(amount, reserveData.decimals);

        // Проверка health factor перед займом
        const userData = await this.getUserReserveData(userId, token);
        const newHealthFactor = await this.calculateNewHealthFactorAfterBorrow(
          userId,
          token,
          amount
        );

        if (newHealthFactor < 1.1) {
          throw new Error('Borrow would result in health factor below safe threshold');
        }

        // Выполнение займа
        const poolWithSigner = this.poolContract.connect(signer) as any;
        const tx = await poolWithSigner.borrow(
          tokenAddress,
          amountInWei,
          2, // variable rate
          0, // referral code
          userAddress // onBehalfOf
        );

        // Сохранение транзакции в БД
        const savedTransaction = await prisma.transaction.create({
          data: {
            userId,
            type: 'BORROW',
            fromToken: `debt${token}`,
            toToken: token,
            amount: amount,
            fee: '0',
            txHash: tx.hash,
            status: 'PENDING',
            metadata: {
              token,
              amount,
              interestRate: 'variable',
              newHealthFactor,
            },
          },
        });

        // Ожидание подтверждения
        const receipt = await tx.wait();
        
        if (receipt?.status === 1) {
          // Обновление позиции в Aave
          const updatedUserData = await this.getUserReserveData(userId, token);
          
          await prisma.aavePosition.upsert({
            where: {
              userId_token: {
                userId,
                token,
              },
            },
            update: {
              borrowedAmount: amount,
              apy: reserveData.variableBorrowRate,
              healthFactor: updatedUserData.healthFactor,
              lastUpdated: new Date(),
            },
            create: {
              userId,
              token,
              borrowedAmount: amount,
              apy: reserveData.variableBorrowRate,
              healthFactor: updatedUserData.healthFactor,
            },
          });

          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
            },
          });

          return {
            txHash: tx.hash,
            borrowedAmount: amount,
            newHealthFactor: updatedUserData.healthFactor,
            variableBorrowRate: reserveData.variableBorrowRate,
          };
        } else {
          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'FAILED',
              errorMessage: 'Transaction reverted',
            },
          });
          throw new Error('Transaction reverted');
        }

      } catch (error) {
        console.error('Error executing borrow:', error);
        throw error;
      }
    });

    return transaction;
  }

  // Погашение займа
  async repay(
    userId: string,
    userPassword: string,
    token: string,
    amount: string
  ): Promise<{
    txHash: string;
    repaidAmount: string;
    remainingDebt: string;
    newHealthFactor: number;
  }> {
    const transaction = await this.prisma.$transaction(async (prisma) => {
      try {
        const signer = await walletService.getSigner(userId, userPassword);
        const userAddress = await signer.getAddress();
        
        const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
        
        if (!tokenAddress) {
          throw new Error('Unsupported token');
        }

        const reserveData = await this.getReserveData(token);
        const amountInWei = ethers.parseUnits(amount, reserveData.decimals);

        // Выполнение погашения
        const poolWithSigner = this.poolContract.connect(signer) as any;
        
        let tx: ethers.ContractTransaction;
        
        if (token === 'ETH') {
          // Для ETH
          tx = await poolWithSigner.repayETH(
            amountInWei,
            2, // rate mode
            userAddress, // onBehalfOf
            { value: amountInWei }
          );
        } else {
          // Для ERC20 токенов
          const erc20Abi = [
            'function approve(address spender, uint256 amount) returns (bool)',
          ];
          
          const tokenContract = new ethers.Contract(tokenAddress, erc20Abi, signer);
          
          // Устанавливаем allowance
          const approveTx = await tokenContract.approve(AAVE_ADDRESSES.POOL, amountInWei);
          await approveTx.wait();
          
          // Погашаем займ
          tx = await poolWithSigner.repay(
            tokenAddress,
            amountInWei,
            2, // rate mode
            userAddress // onBehalfOf
          );
        }

        // Сохранение транзакции в БД
        const savedTransaction = await prisma.transaction.create({
          data: {
            userId,
            type: 'REPAY',
            fromToken: token,
            toToken: `debt${token}`,
            amount: amount,
            fee: '0',
            txHash: tx.hash,
            status: 'PENDING',
            metadata: {
              token,
              amount,
              action: 'repay',
            },
          },
        });

        // Ожидание подтверждения
        const receipt = await tx.wait();
        
        if (receipt?.status === 1) {
          // Обновление позиции в Aave
          const userData = await this.getUserReserveData(userId, token);
          
          await prisma.aavePosition.upsert({
            where: {
              userId_token: {
                userId,
                token,
              },
            },
            update: {
              borrowedAmount: userData.currentVariableDebt,
              healthFactor: userData.healthFactor,
              lastUpdated: new Date(),
            },
          });

          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
            },
          });

          return {
            txHash: tx.hash,
            repaidAmount: amount,
            remainingDebt: userData.currentVariableDebt,
            newHealthFactor: userData.healthFactor,
          };
        } else {
          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'FAILED',
              errorMessage: 'Transaction reverted',
            },
          });
          throw new Error('Transaction reverted');
        }

      } catch (error) {
        console.error('Error executing repay:', error);
        throw error;
      }
    });

    return transaction;
  }

  // Вывод средств
  async withdraw(
    userId: string,
    userPassword: string,
    token: string,
    amount: string
  ): Promise<{
    txHash: string;
    withdrawnAmount: string;
    remainingDeposit: string;
    newHealthFactor: number;
  }> {
    const transaction = await this.prisma.$transaction(async (prisma) => {
      try {
        const signer = await walletService.getSigner(userId, userPassword);
        const userAddress = await signer.getAddress();
        
        const tokenAddress = AAVE_SUPPORTED_TOKENS[token];
        
        if (!tokenAddress) {
          throw new Error('Unsupported token');
        }

        const reserveData = await this.getReserveData(token);
        const amountInWei = ethers.parseUnits(amount, reserveData.decimals);

        // Проверка health factor перед выводом
        const newHealthFactor = await this.calculateNewHealthFactorAfterWithdraw(
          userId,
          token,
          amount
        );

        if (newHealthFactor < 1.1) {
          throw new Error('Withdraw would result in health factor below safe threshold');
        }

        // Выполнение вывода
        const poolWithSigner = this.poolContract.connect(signer) as any;
        
        let tx: ethers.ContractTransaction;
        
        if (token === 'ETH') {
          // Для ETH
          tx = await poolWithSigner.withdrawETH(
            amountInWei,
            userAddress
          );
        } else {
          // Для ERC20 токенов
          tx = await poolWithSigner.withdraw(
            tokenAddress,
            amountInWei,
            userAddress
          );
        }

        // Сохранение транзакции в БД
        const savedTransaction = await prisma.transaction.create({
          data: {
            userId,
            type: 'WITHDRAW',
            fromToken: `a${token}`,
            toToken: token,
            amount: amount,
            fee: '0',
            txHash: tx.hash,
            status: 'PENDING',
            metadata: {
              token,
              amount,
              newHealthFactor,
            },
          },
        });

        // Ожидание подтверждения
        const receipt = await tx.wait();
        
        if (receipt?.status === 1) {
          // Обновление позиции в Aave
          const userData = await this.getUserReserveData(userId, token);
          
          await prisma.aavePosition.upsert({
            where: {
              userId_token: {
                userId,
                token,
              },
            },
            update: {
              depositedAmount: userData.currentATokenBalance,
              healthFactor: userData.healthFactor,
              lastUpdated: new Date(),
            },
          });

          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
            },
          });

          return {
            txHash: tx.hash,
            withdrawnAmount: amount,
            remainingDeposit: userData.currentATokenBalance,
            newHealthFactor: userData.healthFactor,
          };
        } else {
          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'FAILED',
              errorMessage: 'Transaction reverted',
            },
          });
          throw new Error('Transaction reverted');
        }

      } catch (error) {
        console.error('Error executing withdraw:', error);
        throw error;
      }
    });

    return transaction;
  }

  // Расчет нового health factor после займа
  private async calculateNewHealthFactorAfterBorrow(
    userId: string,
    token: string,
    amount: string
  ): Promise<number> {
    try {
      const userData = await this.getUserReserveData(userId, token);
      const reserveData = await this.getReserveData(token);
      
      const amountNumber = parseFloat(amount);
      const currentDebt = parseFloat(userData.currentVariableDebt);
      const totalDebt = currentDebt + amountNumber;
      
      // Получаем общий залог в ETH
      const totalCollateralETH = await this.getUserTotalCollateralETH(userId);
      
      if (totalDebt === 0) {
        return Infinity;
      }
      
      // Упрощенный расчет (в реальности нужно учитывать все активы)
      return totalCollateralETH / totalDebt;
    } catch (error) {
      console.error('Error calculating health factor:', error);
      return 0;
    }
  }

  // Расчет нового health factor после вывода
  private async calculateNewHealthFactorAfterWithdraw(
    userId: string,
    token: string,
    amount: string
  ): Promise<number> {
    try {
      const userData = await this.getUserReserveData(userId, token);
      const reserveData = await this.getReserveData(token);
      
      const amountNumber = parseFloat(amount);
      const currentDeposit = parseFloat(userData.currentATokenBalance);
      const newDeposit = Math.max(0, currentDeposit - amountNumber);
      
      // Получаем общий залог в ETH
      const totalCollateralETH = await this.getUserTotalCollateralETH(userId);
      const totalDebtETH = await this.getUserTotalDebtETH(userId);
      
      if (totalDebtETH === 0) {
        return Infinity;
      }
      
      // Уменьшаем залог на сумму вывода (упрощенно)
      const withdrawalValueETH = amountNumber; // Здесь нужно конвертировать в ETH
      const newCollateralETH = Math.max(0, totalCollateralETH - withdrawalValueETH);
      
      return newCollateralETH / totalDebtETH;
    } catch (error) {
      console.error('Error calculating health factor:', error);
      return 0;
    }
  }

  // Получение общего залога пользователя в ETH
  private async getUserTotalCollateralETH(userId: string): Promise<number> {
    try {
      const wallet = await walletService.getUserWallet(userId);
      
      if (!wallet) {
        return 0;
      }

      // Здесь нужно вызвать метод контракта Aave для получения данных
      // Пока возвращаем мок значение
      return 10;
    } catch (error) {
      console.error('Error getting total collateral:', error);
      return 0;
    }
  }

  // Получение общего долга пользователя в ETH
  private async getUserTotalDebtETH(userId: string): Promise<number> {
    try {
      const wallet = await walletService.getUserWallet(userId);
      
      if (!wallet) {
        return 0;
      }

      // Здесь нужно вызвать метод контракта Aave для получения данных
      // Пока возвращаем мок значение
      return 5;
    } catch (error) {
      console.error('Error getting total debt:', error);
      return 0;
    }
  }

  // Получение всех позиций пользователя в Aave
  async getUserPositions(userId: string) {
    return this.prisma.aavePosition.findMany({
      where: { userId },
      orderBy: { lastUpdated: 'desc' },
    });
  }

  // Получение общей статистики по лендингу
  async getLendingStats(userId: string) {
    const positions = await this.getUserPositions(userId);
    
    let totalDeposited = 0;
    let totalBorrowed = 0;
    let weightedDepositAPY = 0;
    let weightedBorrowAPY = 0;
    
    for (const position of positions) {
      totalDeposited += Number(position.depositedAmount);
      totalBorrowed += Number(position.borrowedAmount);
      
      if (Number(position.depositedAmount) > 0) {
        weightedDepositAPY += Number(position.apy) * Number(position.depositedAmount);
      }
      
      if (Number(position.borrowedAmount) > 0) {
        weightedBorrowAPY += Number(position.apy) * Number(position.borrowedAmount);
      }
    }
    
    const averageDepositAPY = totalDeposited > 0 ? weightedDepositAPY / totalDeposited : 0;
    const averageBorrowAPY = totalBorrowed > 0 ? weightedBorrowAPY / totalBorrowed : 0;
    
    const healthFactors = positions.map(p => p.healthFactor);
    const minHealthFactor = healthFactors.length > 0 ? Math.min(...healthFactors) : 0;
    
    return {
      totalDeposited: totalDeposited.toString(),
      totalBorrowed: totalBorrowed.toString(),
      netPosition: (totalDeposited - totalBorrowed).toString(),
      averageDepositAPY,
      averageBorrowAPY,
      minHealthFactor,
      positionsCount: positions.length,
    };
  }
}

// Singleton instance
export const lendingService = new LendingService();
