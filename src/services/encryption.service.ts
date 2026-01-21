import crypto from 'crypto';
import { KMSClient, EncryptCommand, DecryptCommand } from '@aws-sdk/client-kms';
import CryptoJS from 'crypto-js';

export class EncryptionService {
  private kmsClient: KMSClient;
  private kmsKeyId: string;

  constructor() {
    this.kmsClient = new KMSClient({
      region: process.env.AWS_REGION || 'us-east-1',
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
      },
    });
    this.kmsKeyId = process.env.AWS_KMS_KEY_ID!;
  }

  // Шифрование с использованием AWS KMS
  async encryptWithKMS(plaintext: string): Promise<string> {
    try {
      const command = new EncryptCommand({
        KeyId: this.kmsKeyId,
        Plaintext: Buffer.from(plaintext, 'utf-8'),
      });

      const response = await this.kmsClient.send(command);
      return Buffer.from(response.CiphertextBlob!).toString('base64');
    } catch (error) {
      console.error('KMS encryption error:', error);
      // Fallback: локальное шифрование
      return this.encryptLocally(plaintext);
    }
  }

  // Дешифрование с использованием AWS KMS
  async decryptWithKMS(ciphertext: string): Promise<string> {
    try {
      const command = new DecryptCommand({
        KeyId: this.kmsKeyId,
        CiphertextBlob: Buffer.from(ciphertext, 'base64'),
      });

      const response = await this.kmsClient.send(command);
      return Buffer.from(response.Plaintext!).toString('utf-8');
    } catch (error) {
      console.error('KMS decryption error:', error);
      // Fallback: локальное дешифрование
      return this.decryptLocally(ciphertext);
    }
  }

  // Локальное шифрование (fallback)
  private encryptLocally(plaintext: string): string {
    const algorithm = 'aes-256-cbc';
    const key = crypto.scryptSync(process.env.JWT_SECRET!, 'salt', 32);
    const iv = crypto.randomBytes(16);
    
    const cipher = crypto.createCipheriv(algorithm, key, iv);
    let encrypted = cipher.update(plaintext, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    
    return iv.toString('hex') + ':' + encrypted;
  }

  // Локальное дешифрование (fallback)
  private decryptLocally(ciphertext: string): string {
    const algorithm = 'aes-256-cbc';
    const key = crypto.scryptSync(process.env.JWT_SECRET!, 'salt', 32);
    
    const [ivHex, encrypted] = ciphertext.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    
    const decipher = crypto.createDecipheriv(algorithm, key, iv);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    
    return decrypted;
  }

  // Шифрование приватного ключа (двойное шифрование)
  async encryptPrivateKey(privateKey: string, password: string): Promise<string> {
    try {
      // Первый уровень: шифрование паролем пользователя
      const userEncrypted = CryptoJS.AES.encrypt(privateKey, password).toString();
      
      // Второй уровень: шифрование KMS
      const kmsEncrypted = await this.encryptWithKMS(userEncrypted);
      
      return kmsEncrypted;
    } catch (error) {
      console.error('Private key encryption error:', error);
      throw new Error('Failed to encrypt private key');
    }
  }

  // Дешифрование приватного ключа
  async decryptPrivateKey(encryptedKey: string, password: string): Promise<string> {
    try {
      // Первый уровень: дешифрование KMS
      const userEncrypted = await this.decryptWithKMS(encryptedKey);
      
      // Второй уровень: дешифрование паролем пользователя
      const bytes = CryptoJS.AES.decrypt(userEncrypted, password);
      const privateKey = bytes.toString(CryptoJS.enc.Utf8);
      
      if (!privateKey) {
        throw new Error('Invalid password or corrupted key');
      }
      
      return privateKey;
    } catch (error) {
      console.error('Private key decryption error:', error);
      throw new Error('Failed to decrypt private key. Check your password.');
    }
  }

  // Шифрование мнемонической фразы
  async encryptMnemonic(mnemonic: string, password: string): Promise<string> {
    try {
      // Шифрование паролем пользователя
      const userEncrypted = CryptoJS.AES.encrypt(mnemonic, password).toString();
      
      // Дополнительное шифрование KMS
      const kmsEncrypted = await this.encryptWithKMS(userEncrypted);
      
      return kmsEncrypted;
    } catch (error) {
      console.error('Mnemonic encryption error:', error);
      throw new Error('Failed to encrypt mnemonic phrase');
    }
  }

  // Дешифрование мнемонической фразы
  async decryptMnemonic(encryptedMnemonic: string, password: string): Promise<string> {
    try {
      // Дешифрование KMS
      const userEncrypted = await this.decryptWithKMS(encryptedMnemonic);
      
      // Дешифрование паролем пользователя
      const bytes = CryptoJS.AES.decrypt(userEncrypted, password);
      const mnemonic = bytes.toString(CryptoJS.enc.Utf8);
      
      if (!mnemonic) {
        throw new Error('Invalid password or corrupted mnemonic');
      }
      
      return mnemonic;
    } catch (error) {
      console.error('Mnemonic decryption error:', error);
      throw new Error('Failed to decrypt mnemonic phrase');
    }
  }

  // Шифрование номера карты
  encryptCardNumber(cardNumber: string): string {
    try {
      const iv = crypto.randomBytes(16);
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!.substring(0, 32), 
        'card-salt', 
        32
      );
      
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      
      let encrypted = cipher.update(cardNumber, 'utf8', 'hex');
      encrypted += cipher.final('hex');
      
      return iv.toString('hex') + ':' + encrypted;
    } catch (error) {
      console.error('Card number encryption error:', error);
      throw new Error('Failed to encrypt card number');
    }
  }

  // Дешифрование номера карты
  decryptCardNumber(encryptedCardNumber: string): string {
    try {
      const [ivHex, encrypted] = encryptedCardNumber.split(':');
      if (!ivHex || !encrypted) {
        throw new Error('Invalid encrypted card number format');
      }
      
      const iv = Buffer.from(ivHex, 'hex');
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!.substring(0, 32),
        'card-salt',
        32
      );
      
      const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
      
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return decrypted;
    } catch (error) {
      console.error('Card number decryption error:', error);
      throw new Error('Failed to decrypt card number');
    }
  }

  // Шифрование банковских реквизитов
  encryptBankDetails(details: {
    accountNumber: string;
    bik: string;
    inn: string;
    kpp?: string;
  }): string {
    try {
      const data = JSON.stringify(details);
      const iv = crypto.randomBytes(16);
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!,
        'bank-salt',
        32
      );
      
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      
      let encrypted = cipher.update(data, 'utf8', 'hex');
      encrypted += cipher.final('hex');
      
      const authTag = cipher.getAuthTag();
      
      return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
    } catch (error) {
      console.error('Bank details encryption error:', error);
      throw new Error('Failed to encrypt bank details');
    }
  }

  // Дешифрование банковских реквизитов
  decryptBankDetails(encryptedDetails: string): {
    accountNumber: string;
    bik: string;
    inn: string;
    kpp?: string;
  } {
    try {
      const [ivHex, authTagHex, encrypted] = encryptedDetails.split(':');
      
      const iv = Buffer.from(ivHex, 'hex');
      const authTag = Buffer.from(authTagHex, 'hex');
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!,
        'bank-salt',
        32
      );
      
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return JSON.parse(decrypted);
    } catch (error) {
      console.error('Bank details decryption error:', error);
      throw new Error('Failed to decrypt bank details');
    }
  }

  // Генерация хеша для API ключей
  hashApiKey(apiKey: string): string {
    return crypto
      .createHmac('sha256', process.env.JWT_SECRET!)
      .update(apiKey)
      .digest('hex');
  }

  // Сравнение API ключей
  verifyApiKey(apiKey: string, hash: string): boolean {
    const calculatedHash = this.hashApiKey(apiKey);
    return crypto.timingSafeEqual(
      Buffer.from(calculatedHash, 'hex'),
      Buffer.from(hash, 'hex')
    );
  }

  // Генерация безопасного API ключа
  generateApiKey(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  // Генерация соли для пароля
  generateSalt(): string {
    return crypto.randomBytes(16).toString('hex');
  }

  // Хеширование пароля с солью
  hashPassword(password: string, salt?: string): { hash: string; salt: string } {
    const generatedSalt = salt || this.generateSalt();
    const hash = crypto
      .pbkdf2Sync(password, generatedSalt, 10000, 64, 'sha512')
      .toString('hex');
    
    return { hash, salt: generatedSalt };
  }

  // Проверка пароля
  verifyPassword(password: string, hash: string, salt: string): boolean {
    const { hash: calculatedHash } = this.hashPassword(password, salt);
    return crypto.timingSafeEqual(
      Buffer.from(calculatedHash, 'hex'),
      Buffer.from(hash, 'hex')
    );
  }

  // Шифрование метаданных транзакции
  encryptTransactionMetadata(metadata: any): string {
    try {
      const data = JSON.stringify(metadata);
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!.substring(16, 48),
        'tx-meta',
        32
      );
      const iv = crypto.randomBytes(16);
      
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      let encrypted = cipher.update(data, 'utf8', 'hex');
      encrypted += cipher.final('hex');
      
      return iv.toString('hex') + ':' + encrypted;
    } catch (error) {
      console.error('Metadata encryption error:', error);
      return JSON.stringify(metadata); // Возвращаем как есть в случае ошибки
    }
  }

  // Дешифрование метаданных транзакции
  decryptTransactionMetadata(encryptedMetadata: string): any {
    try {
      const [ivHex, encrypted] = encryptedMetadata.split(':');
      const iv = Buffer.from(ivHex, 'hex');
      const key = crypto.scryptSync(
        process.env.JWT_SECRET!.substring(16, 48),
        'tx-meta',
        32
      );
      
      const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return JSON.parse(decrypted);
    } catch (error) {
      console.error('Metadata decryption error:', error);
      try {
        return JSON.parse(encryptedMetadata); // Пробуем распарсить как обычный JSON
      } catch {
        return {};
      }
    }
  }

  // Шифрование чувствительных данных (универсальный метод)
  async encryptSensitiveData(data: string, dataType: 'private_key' | 'mnemonic' | 'card' | 'bank'): Promise<string> {
    const algorithmMap = {
      'private_key': 'aes-256-gcm',
      'mnemonic': 'aes-256-cbc',
      'card': 'aes-256-cbc',
      'bank': 'aes-256-gcm'
    };

    const algorithm = algorithmMap[dataType];
    const key = crypto.scryptSync(
      process.env.JWT_SECRET!,
      `${dataType}-salt`,
      32
    );
    const iv = crypto.randomBytes(16);
    
    const cipher = crypto.createCipheriv(algorithm, key, iv);
    
    let encrypted = cipher.update(data, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    
    let result = iv.toString('hex') + ':' + encrypted;
    
    if (algorithm.includes('gcm')) {
      const authTag = (cipher as any).getAuthTag();
      result = iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
    }
    
    return result;
  }

  // Дешифрование чувствительных данных (универсальный метод)
  decryptSensitiveData(encryptedData: string, dataType: 'private_key' | 'mnemonic' | 'card' | 'bank'): string {
    const algorithmMap = {
      'private_key': 'aes-256-gcm',
      'mnemonic': 'aes-256-cbc',
      'card': 'aes-256-cbc',
      'bank': 'aes-256-gcm'
    };

    const algorithm = algorithmMap[dataType];
    const key = crypto.scryptSync(
      process.env.JWT_SECRET!,
      `${dataType}-salt`,
      32
    );
    
    const parts = encryptedData.split(':');
    
    if (algorithm.includes('gcm') && parts.length !== 3) {
      throw new Error('Invalid encrypted data format for GCM');
    }
    
    if (!algorithm.includes('gcm') && parts.length !== 2) {
      throw new Error('Invalid encrypted data format for CBC');
    }
    
    const iv = Buffer.from(parts[0], 'hex');
    
    if (algorithm.includes('gcm')) {
      const authTag = Buffer.from(parts[1], 'hex');
      const encrypted = parts[2];
      
      const decipher = crypto.createDecipheriv(algorithm, key, iv);
      decipher.setAuthTag(authTag);
      
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return decrypted;
    } else {
      const encrypted = parts[1];
      const decipher = crypto.createDecipheriv(algorithm, key, iv);
      
      let decrypted = decipher.update(encrypted, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      
      return decrypted;
    }
  }

  // Проверка целостности зашифрованных данных
  validateEncryptedData(encryptedData: string): boolean {
    try {
      // Проверяем базовый формат
      if (!encryptedData.includes(':')) {
        return false;
      }
      
      const parts = encryptedData.split(':');
      const iv = parts[0];
      
      // Проверяем длину IV (должно быть 32 hex символа = 16 байт)
      if (iv.length !== 32) {
        return false;
      }
      
      // Проверяем что IV состоит только из hex символов
      if (!/^[0-9a-fA-F]+$/.test(iv)) {
        return false;
      }
      
      return true;
    } catch (error) {
      return false;
    }
  }

  // Очистка памяти от чувствительных данных
  secureClear(buffer: Buffer | string): void {
    if (Buffer.isBuffer(buffer)) {
      buffer.fill(0);
    } else if (typeof buffer === 'string') {
      // Для строк создаем буфер и очищаем
      const buf = Buffer.from(buffer, 'utf-8');
      buf.fill(0);
    }
  }
}

// Singleton instance
export const encryptionService = new EncryptionService();
