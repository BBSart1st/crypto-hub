import { ethers } from 'ethers';
import { 
  CurrencyAmount, 
  TradeType,
  Percent,
  Token as UniswapToken,
  ChainId,
} from '@uniswap/sdk-core';
import { SwapRouter } from '@uniswap/v3-sdk';
import { AlphaRouter, SwapType } from '@uniswap/smart-order-router';
import { PrismaClient } from '@prisma/client';
import { walletService } from './wallet.service';

// Конфигурация поддерживаемых токенов
const SUPPORTED_TOKENS: { [symbol: string]: UniswapToken } = {
  ETH: new UniswapToken(
    ChainId.MAINNET,
    '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE',
    18,
    'ETH',
    'Ethereum'
  ),
  USDT: new UniswapToken(
    ChainId.MAINNET,
    '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    6,
    'USDT',
    'Tether'
  ),
  USDC: new UniswapToken(
    ChainId.MAINNET,
    '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    6,
    'USDC',
    'USD Coin'
  ),
  DAI: new UniswapToken(
    ChainId.MAINNET,
    '0x6B175474E89094C44Da98b954EedeAC495271d0F',
    18,
    'DAI',
    'Dai Stablecoin'
  ),
  WBTC: new UniswapToken(
    ChainId.MAINNET,
    '0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599',
    8,
    'WBTC',
    'Wrapped Bitcoin'
  ),
};

// Адреса комиссионных кошельков
const FEE_WALLETS = {
  WALLET_1: process.env.FEE_WALLET_1 || '0x0000000000000000000000000000000000000000',
  WALLET_2: process.env.FEE_WALLET_2 || '0x0000000000000000000000000000000000000000',
};

export class SwapService {
  private prisma: PrismaClient;
  private provider: ethers.JsonRpcProvider;
  private router: AlphaRouter;

  constructor() {
    this.prisma = new PrismaClient();
    this.provider = new ethers.JsonRpcProvider(process.env.ETHEREUM_RPC_URL);
    this.router = new AlphaRouter({
      chainId: ChainId.MAINNET,
      provider: this.provider,
    });
  }

  // Получение котировки для свопа
  async getSwapQuote(
    fromToken: string,
    toToken: string,
    amount: string,
    slippage: number = 0.5
  ): Promise<{
    inputAmount: string;
    outputAmount: string;
    minOutputAmount: string;
    priceImpact: string;
    gasEstimate: string;
    fee: string;
    route: any[];
  }> {
    try {
      const fromTokenObj = SUPPORTED_TOKENS[fromToken];
      const toTokenObj = SUPPORTED_TOKENS[toToken];

      if (!fromTokenObj || !toTokenObj) {
        throw new Error('Unsupported token');
      }

      const amountIn = CurrencyAmount.fromRawAmount(
        fromTokenObj,
        ethers.parseUnits(amount, fromTokenObj.decimals).toString()
      );

      // Получение маршрута через Uniswap Smart Order Router
      const route = await this.router.route(
        amountIn,
        toTokenObj,
        TradeType.EXACT_INPUT,
        {
          recipient: '0x0000000000000000000000000000000000000000',
          slippageTolerance: new Percent(slippage * 100, 10_000),
          deadline: Math.floor(Date.now() / 1000) + 1800,
          type: SwapType.SWAP_ROUTER_02,
        }
      );

      if (!route || !route.quote) {
        throw new Error('No route found');
      }

      const { quote, estimatedGasUsed } = route;
      const slippagePercent = new Percent(slippage * 100, 10_000);
      const minAmountOut = quote.subtract(quote.multiply(slippagePercent));

      // Расчет комиссии (1%)
      const feePercentage = new Percent(1, 100);
      const feeAmount = quote.multiply(feePercentage);

      // Расчет цены влияния
      const priceImpact = route.estimatedPriceImpact
        ? route.estimatedPriceImpact.toSignificant(4)
        : '0';

      return {
        inputAmount: amount,
        outputAmount: ethers.formatUnits(quote.quotient.toString(), toTokenObj.decimals),
        minOutputAmount: ethers.formatUnits(minAmountOut.quotient.toString(), toTokenObj.decimals),
        priceImpact,
        gasEstimate: estimatedGasUsed?.toString() || '0',
        fee: ethers.formatUnits(feeAmount.quotient.toString(), toTokenObj.decimals),
        route: route.route || [],
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting swap quote:', errorMessage);
      throw new Error('Failed to get swap quote');
    }
  }

  // Выполнение свопа
  async executeSwap(
    userId: string,
    userPassword: string,
    fromToken: string,
    toToken: string,
    amount: string,
    slippage: number = 0.5
  ): Promise<{
    txHash: string;
    inputAmount: string;
    outputAmount: string;
    fee: string;
  }> {
    const transaction = await this.prisma.$transaction(async (prisma: PrismaClient) => {
      try {
        // 1. Получение котировки
        const quote = await this.getSwapQuote(fromToken, toToken, amount, slippage);

        // 2. Получение подписанта
        const signer = await walletService.getSigner(userId, userPassword);
        const userAddress = await signer.getAddress();

        // 3. Создание транзакции свопа
        const fromTokenObj = SUPPORTED_TOKENS[fromToken];
        const toTokenObj = SUPPORTED_TOKENS[toToken];

        const amountIn = CurrencyAmount.fromRawAmount(
          fromTokenObj,
          ethers.parseUnits(amount, fromTokenObj.decimals).toString()
        );

        // Получение оптимального маршрута
        const route = await this.router.route(
          amountIn,
          toTokenObj,
          TradeType.EXACT_INPUT,
          {
            recipient: userAddress,
            slippageTolerance: new Percent(slippage * 100, 10_000),
            deadline: Math.floor(Date.now() / 1000) + 1800,
            type: SwapType.SWAP_ROUTER_02,
          }
        );

        if (!route) {
          throw new Error('No route found');
        }

        // 4. Подготовка данных транзакции
        const swapParams = {
          route,
          tradeType: TradeType.EXACT_INPUT,
          inputAmount: amountIn,
          slippageTolerance: new Percent(slippage * 100, 10_000),
          recipient: userAddress,
          deadline: Math.floor(Date.now() / 1000) + 1800,
        };

        // 5. Создание callData для транзакции
        const { calldata, value } = SwapRouter.swapCallParameters([route.trade!], swapParams);

        // 6. Подготовка транзакции
        const transactionRequest: ethers.TransactionRequest = {
          from: userAddress,
          to: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', // Uniswap V3 Router
          data: calldata,
          value: value.toString(),
        };

        // 7. Оценка газа
        const gasLimit = await this.provider.estimateGas(transactionRequest);
        transactionRequest.gasLimit = gasLimit;

        // 8. Получение текущего газа
        const feeData = await this.provider.getFeeData();
        transactionRequest.maxFeePerGas = feeData.maxFeePerGas;
        transactionRequest.maxPriorityFeePerGas = feeData.maxPriorityFeePerGas;

        // 9. Отправка транзакции
        const tx = await signer.sendTransaction(transactionRequest);
        const txHash = tx.hash;

        // 10. Расчет комиссии для распределения
        const feeAmount = ethers.parseUnits(quote.fee, toTokenObj.decimals);
        const halfFee = feeAmount / 2n;

        // 11. Отправка комиссии на кошельки
        await this.distributeFees(signer, toTokenObj, halfFee);

        // 12. Сохранение транзакции в БД
        const savedTransaction = await prisma.transaction.create({
          data: {
            userId,
            type: 'SWAP',
            fromToken,
            toToken,
            amount: amount,
            fee: quote.fee,
            txHash: txHash,
            status: 'PENDING',
            metadata: {
              slippage,
              quote: quote.outputAmount,
              minOutput: quote.minOutputAmount,
              gasUsed: quote.gasEstimate,
              priceImpact: quote.priceImpact,
            },
          },
        });

        // 13. Ожидание подтверждения
        const receipt = await tx.wait();
        
        if (receipt?.status === 1) {
          await prisma.transaction.update({
            where: { id: savedTransaction.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
            },
          });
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

        return {
          txHash: txHash,
          inputAmount: amount,
          outputAmount: quote.outputAmount,
          fee: quote.fee,
        };

      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        console.error('Error executing swap:', errorMessage);
        throw error;
      }
    });

    return transaction;
  }

  // Распределение комиссий между кошельками
  private async distributeFees(
    signer: ethers.Wallet,
    token: UniswapToken,
    halfFee: bigint
  ): Promise<void> {
    try {
      // Если токен ETH, отправляем напрямую
      if (token.symbol === 'ETH') {
        // Отправка на первый кошелек
        const tx1 = await signer.sendTransaction({
          to: FEE_WALLETS.WALLET_1,
          value: halfFee,
        });
        await tx1.wait();

        // Отправка на второй кошелек
        const tx2 = await signer.sendTransaction({
          to: FEE_WALLETS.WALLET_2,
          value: halfFee,
        });
        await tx2.wait();
      } else {
        // Для ERC20 токенов нужен вызов transfer
        const erc20Abi = [
          'function transfer(address to, uint256 amount) returns (bool)',
        ];
        
        const tokenContract = new ethers.Contract(token.address, erc20Abi, signer);

        // Отправка на первый кошелек
        const tx1 = await tokenContract.transfer(FEE_WALLETS.WALLET_1, halfFee);
        await tx1.wait();

        // Отправка на второй кошелек
        const tx2 = await tokenContract.transfer(FEE_WALLETS.WALLET_2, halfFee);
        await tx2.wait();
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error distributing fees:', errorMessage);
      // Не прерываем основную транзакцию из-за ошибки распределения комиссий
    }
  }

  // Получение истории свопов пользователя
  async getUserSwaps(
    userId: string,
    limit: number = 20,
    offset: number = 0
  ) {
    return this.prisma.transaction.findMany({
      where: {
        userId,
        type: 'SWAP',
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
  }

  // Получение балансов токенов пользователя
  async getUserTokenBalances(userId: string): Promise<{ [symbol: string]: string }> {
    try {
      const wallet = await walletService.getUserWallet(userId);
      
      if (!wallet) {
        throw new Error('Wallet not found');
      }

      const balances: { [symbol: string]: string } = {};

      // Проверяем балансы для каждого поддерживаемого токена
      for (const [symbol, token] of Object.entries(SUPPORTED_TOKENS)) {
        if (symbol === 'ETH') {
          const balance = await this.provider.getBalance(wallet.address);
          balances[symbol] = ethers.formatEther(balance);
        } else {
          const erc20Abi = ['function balanceOf(address) view returns (uint256)'];
          const tokenContract = new ethers.Contract(token.address, erc20Abi, this.provider);
          
          try {
            const balance = await tokenContract.balanceOf(wallet.address);
            balances[symbol] = ethers.formatUnits(balance, token.decimals);
          } catch (error) {
            balances[symbol] = '0';
          }
        }
      }

      return balances;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting token balances:', errorMessage);
      throw error;
    }
  }

  // Получение цен токенов
  async getTokenPrices(): Promise<{ [symbol: string]: number }> {
    try {
      return {
        'ETH': 3100,
        'USDT': 1,
        'USDC': 1,
        'DAI': 1,
        'WBTC': 61000,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting token prices:', errorMessage);
      throw error;
    }
  }

  // Проверка доступности свопа
  async checkSwapAvailability(
    fromToken: string,
    toToken: string,
    amount: string
  ): Promise<{
    available: boolean;
    reason?: string;
    minAmount?: string;
    maxAmount?: string;
  }> {
    try {
      // Проверка поддерживаемых токенов
      if (!SUPPORTED_TOKENS[fromToken] || !SUPPORTED_TOKENS[toToken]) {
        return {
          available: false,
          reason: 'Unsupported token pair',
        };
      }

      // Проверка минимальной суммы
      const minAmount = '0.0001';
      if (parseFloat(amount) < parseFloat(minAmount)) {
        return {
          available: false,
          reason: 'Amount below minimum',
          minAmount,
        };
      }

      // Проверка наличия ликвидности
      const quote = await this.getSwapQuote(fromToken, toToken, '0.001');
      
      if (!quote || parseFloat(quote.outputAmount) === 0) {
        return {
          available: false,
          reason: 'Insufficient liquidity',
        };
      }

      return {
        available: true,
        minAmount,
        maxAmount: '1000',
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error checking swap availability:', errorMessage);
      return {
        available: false,
        reason: 'Service temporarily unavailable',
      };
    }
  }

  // Получение рекомендуемого slippage
  getRecommendedSlippage(token: string): number {
    const slippageMap: { [symbol: string]: number } = {
      'ETH': 0.5,
      'USDT': 0.1,
      'USDC': 0.1,
      'DAI': 0.1,
      'WBTC': 1.0,
    };

    return slippageMap[token] || 0.5;
  }

  // Получение статистики по свопам
  async getSwapStats(userId: string) {
    const [totalSwaps, totalVolume, todaySwaps, todayVolume] = await Promise.all([
      this.prisma.transaction.count({
        where: {
          userId,
          type: 'SWAP',
          status: 'COMPLETED',
        },
      }),
      this.prisma.transaction.aggregate({
        where: {
          userId,
          type: 'SWAP',
          status: 'COMPLETED',
        },
        _sum: {
          amount: true,
        },
      }),
      this.prisma.transaction.count({
        where: {
          userId,
          type: 'SWAP',
          status: 'COMPLETED',
          createdAt: {
            gte: new Date(new Date().setHours(0, 0, 0, 0)),
          },
        },
      }),
      this.prisma.transaction.aggregate({
        where: {
          userId,
          type: 'SWAP',
          status: 'COMPLETED',
          createdAt: {
            gte: new Date(new Date().setHours(0, 0, 0, 0)),
          },
        },
        _sum: {
          amount: true,
        },
      }),
    ]);

    return {
      totalSwaps,
      totalVolume: totalVolume._sum.amount || '0',
      todaySwaps,
      todayVolume: todayVolume._sum.amount || '0',
    };
  }
}

// Singleton instance
export const swapService = new SwapService();
