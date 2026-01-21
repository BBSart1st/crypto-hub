import { ethers } from 'ethers';
import { PrismaClient } from '@prisma/client';
import { encryptionService } from './encryption.service';

// Рекомендуется передавать prisma как зависимость (инъекция)
export class WalletService {
  private prisma: PrismaClient;
  private provider: ethers.JsonRpcProvider;

  constructor(prismaClient: PrismaClient) {
    this.prisma = prismaClient;
    this.provider = new ethers.JsonRpcProvider(process.env.ETHEREUM_RPC_URL);
  }

  // Создание нового HD кошелька для пользователя
  async createWalletForUser(
    userId: string,
    userPassword: string
  ): Promise<{
    address: string;
    encryptedPrivateKey: string;
    encryptedMnemonic: string;
  }> {
    try {
      const wallet = ethers.Wallet.createRandom();
      const mnemonic = wallet.mnemonic!.phrase; // ← исправлено: убран пробел
      const privateKey = wallet.privateKey;
      const address = wallet.address;

      const encryptedPrivateKey = await encryptionService.encryptPrivateKey(privateKey, userPassword);
      const encryptedMnemonic = await encryptionService.encryptMnemonic(mnemonic, userPassword);

      await this.prisma.wallet.create({
        data: {
          userId,
          address,
          encryptedPrivateKey,
          encryptedMnemonic,
          network: 'ethereum',
        },
      });

      return { address, encryptedPrivateKey, encryptedMnemonic };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error creating wallet:', errorMessage);
      throw new Error('Failed to create wallet for user');
    }
  }

  async getUserWallet(userId: string) {
    return this.prisma.wallet.findUnique({
      where: { userId },
    });
  }

  async getPrivateKey(userId: string, userPassword: string): Promise<string> {
    try {
      const wallet = await this.getUserWallet(userId);
      if (!wallet) {
        throw new Error('Wallet not found');
      }
      return await encryptionService.decryptPrivateKey(wallet.encryptedPrivateKey, userPassword);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting private key:', errorMessage);
      throw new Error('Failed to get private key. Check your password.');
    }
  }

  async getSigner(userId: string, userPassword: string): Promise<ethers.Wallet> {
    try {
      const privateKey = await this.getPrivateKey(userId, userPassword);
      return new ethers.Wallet(privateKey, this.provider);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error creating signer:', errorMessage);
      throw error;
    }
  }

  async getWalletBalance(userId: string): Promise<{
    ethereum: string;
    tokens: { [symbol: string]: string };
  }> {
    try {
      const wallet = await this.getUserWallet(userId);
      if (!wallet) {
        throw new Error('Wallet not found');
      }

      const ethBalance = await this.provider.getBalance(wallet.address);
      const ethBalanceFormatted = ethers.formatEther(ethBalance);

      const tokens = {
        USDC: '0',
        USDT: '0',
        DAI: '0',
        WBTC: '0',
      };

      return { ethereum: ethBalanceFormatted, tokens };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting wallet balance:', errorMessage);
      throw error;
    }
  }

  static isValidAddress(address: string): boolean {
    return ethers.isAddress(address);
  }

  async getTransactionHistory(userId: string, limit: number = 50, offset: number = 0) {
    return this.prisma.transaction.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
      skip: offset,
    });
  }

  async getGasPrice(): Promise<{ slow: string; average: string; fast: string }> {
    try {
      const feeData = await this.provider.getFeeData();
      const gasPrice = feeData.gasPrice || 0n;
      const formatted = ethers.formatUnits(gasPrice, 'gwei');
      return {
        slow: formatted,
        average: formatted,
        fast: formatted,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting gas price:', errorMessage);
      return { slow: '20', average: '30', fast: '40' };
    }
  }

  async estimateGas(transaction: ethers.TransactionRequest): Promise<bigint> {
    try {
      return await this.provider.estimateGas(transaction); // ← пробел убран
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error estimating gas:', errorMessage);
      return 21000n;
    }
  }

  async sendTransaction(
    userId: string,
    userPassword: string,
    transaction: ethers.TransactionRequest
  ): Promise<ethers.TransactionResponse> {
    try {
      const signer = await this.getSigner(userId, userPassword);
      const estimatedGas = await this.estimateGas(transaction);
      const tx = await signer.sendTransaction({
        ...transaction,
        gasLimit: estimatedGas,
      });
      return tx;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error sending transaction:', errorMessage); // ← исправлено: убран пробел
      throw error;
    }
  }

  async signMessage(userId: string, userPassword: string, message: string): Promise<string> {
    try {
      const signer = await this.getSigner(userId, userPassword);
      return await signer.signMessage(message);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error signing message:', errorMessage); // ← исправлено
      throw error;
    }
  }

  static verifyMessage(message: string, signature: string): string {
    return ethers.verifyMessage(message, signature);
  }

  async getNonce(address: string): Promise<number> {
    return this.provider.getTransactionCount(address, 'pending');
  }

  async getTransaction(txHash: string): Promise<ethers.TransactionResponse | null> {
    try {
      return await this.provider.getTransaction(txHash);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting transaction:', errorMessage);
      return null;
    }
  }

  async getTransactionReceipt(txHash: string): Promise<ethers.TransactionReceipt | null> {
    try {
      return await this.provider.getTransactionReceipt(txHash); // ← пробел убран
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error'; // ← пробел убран
      console.error('Error getting transaction receipt:', errorMessage);
      return null;
    }
  }

  async getBlockNumber(): Promise<number> {
    return this.provider.getBlockNumber();
  }

  async getBlock(blockNumber: number): Promise<ethers.Block | null> {
    try {
      return await this.provider.getBlock(blockNumber);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting block:', errorMessage);
      return null;
    }
  }

  async checkConnection(): Promise<boolean> {
    try {
      await this.provider.getBlockNumber();
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Node connection error:', errorMessage);
      return false;
    }
  }

  async getNetworkInfo(): Promise<{ chainId: number; name: string; ensAddress: string | null }> {
    const network = await this.provider.getNetwork();
    return {
      chainId: Number(network.chainId),
      name: network.name,
      ensAddress: network.ensAddress || null,
    };
  }

  static createWalletFromMnemonic(mnemonic: string, index: number = 0): ethers.HDNodeWallet {
    return ethers.HDNodeWallet.fromPhrase(mnemonic, undefined, `m/44'/60'/0'/0/${index}`);
  }

  async generateDepositAddress(userId: string): Promise<string> {
    const wallet = await this.getUserWallet(userId);
    if (!wallet) {
      throw new Error('Wallet not found');
    }
    return wallet.address;
  }

  // TODO: Реализовать проверку исходящих транзакций
  async hasOutgoingTransactions(address: string, hours: number = 24): Promise<boolean> {
    return false;
  }

  async getRecommendedFee(): Promise<{
    maxPriorityFeePerGas: string;
    maxFeePerGas: string;
    gasPrice: string;
  }> {
    try {
      const feeData = await this.provider.getFeeData();
      return {
        maxPriorityFeePerGas: ethers.formatUnits(feeData.maxPriorityFeePerGas || 0n, 'gwei'),
        maxFeePerGas: ethers.formatUnits(feeData.maxFeePerGas || 0n, 'gwei'),
        gasPrice: ethers.formatUnits(feeData.gasPrice || 0n, 'gwei'),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('Error getting recommended fee:', errorMessage); // ← пробел убран
      return {
        maxPriorityFeePerGas: '1',
        maxFeePerGas: '30',
        gasPrice: '30',
      };
    }
  }

  static isValidPrivateKey(privateKey: string): boolean {
    try {
      new ethers.Wallet(privateKey);
      return true;
    } catch {
      return false;
    }
  }

  static isValidMnemonic(mnemonic: string): boolean {
    return ethers.Mnemonic.isValidMnemonic(mnemonic);
  }

  secureClearWalletData(_wallet: ethers.Wallet): void {
    // В ethers.js нет безопасного способа очистки из памяти
    // Рассмотрите использование secure-wipe библиотек при необходимости
  }
}

// ❌ УБРАНО: export const walletService = new WalletService();
// Вместо этого — создавайте экземпляр в server.ts с общим prisma
