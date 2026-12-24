import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Chat, ChatUser, Device, RefreshToken, User } from '@prisma/client';

// ==================== Test-double factories ====================
// Полные скалярные формы моделей Prisma: vi.mocked() проверяет возвращаемое
// значение мока по реальному типу делегата, поэтому частичные объекты
// («как раньше через as any») здесь запрещены. Отношения в типах Prisma
// опциональны и в фабриках не заполняются.

function makeUser(overrides: Partial<User> = {}): User {
  const base: User = {
    id: 'test-user-id-123',
    username: 'testuser_base',
    displayName: 'Test User',
    password: '$argon2id$v=19$m=65536,p=4,t=3$mocksalt$mockhash',
    avatar: null,
    status: 'OFFLINE',
    lastSeen: null,
    readReceipts: true,
    showOnlineStatus: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return Object.assign(base, overrides);
}

function makeDevice(overrides: Partial<Device> = {}): Device {
  const base: Device = {
    id: 'dev_row_test',
    deviceId: 'dev_test-device-id',
    signalDeviceId: 1,
    name: 'Test Device',
    type: 'WEB',
    pushToken: null,
    fingerprint: null,
    lastSeen: null,
    verifiedAt: null,
    isActive: true,
    lastCodeRequestAt: null,
    lockedUntil: null,
    generationCount: 0,
    failedAttempts: 0,
    userId: 'test-user-id-123',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return Object.assign(base, overrides);
}

function makeChat(overrides: Partial<Chat> = {}): Chat {
  const base: Chat = {
    id: 'chat-favorites',
    name: null,
    type: 'PRIVATE',
    avatar: null,
    isGroup: false,
    requireApproval: false,
    historyAccess: 'ALL',
    inviteCode: null,
    inviteCodeExpiresAt: null,
    isMuted: false,
    mutedUntil: null,
    isPinned: false,
    isArchived: false,
    description: null,
    attributesAccess: 'ADMIN_AND_OWNER',
    memberAddAccess: 'ADMIN_AND_OWNER',
    inviteLinkAccess: 'ADMIN_AND_OWNER',
    inviteLinkRevokedAt: null,
    createdById: 'test-user-id-123',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  return Object.assign(base, overrides);
}

function makeChatUser(overrides: Partial<ChatUser> = {}): ChatUser {
  const base: ChatUser = {
    id: 'chatuser_test',
    role: 'OWNER',
    status: 'ACTIVE',
    lastReadAt: null,
    unreadCount: 0,
    isArchived: false,
    isPinned: false,
    chatId: 'chat-favorites',
    userId: 'test-user-id-123',
    joinedAt: new Date(),
  };
  return Object.assign(base, overrides);
}

function makeRefreshToken(overrides: Partial<RefreshToken> = {}): RefreshToken {
  const base: RefreshToken = {
    id: 'refresh-token-id',
    token: 'mock-refresh-token',
    tokenHash: null,
    userId: 'test-user-id-123',
    deviceId: null,
    familyId: 'family-test',
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    revokedAt: null,
    createdAt: new Date(),
  };
  return Object.assign(base, overrides);
}

// Mock the prisma client - must be before imports
vi.mock('../../prisma/client', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    device: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    chat: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    chatUser: {
      create: vi.fn(),
      createMany: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    refreshToken: {
      create: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    deviceKey: {
      deleteMany: vi.fn(),
    },
    senderKey: {
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn((fn) => 
      fn({
        user: { 
          create: vi.fn((data) => Promise.resolve({ id: 'tx-user-id', ...data.data, createdAt: new Date() })), 
          findUnique: vi.fn(), 
          findFirst: vi.fn() 
        },
        device: { 
          create: vi.fn(), 
          findUnique: vi.fn(), 
          findMany: vi.fn().mockResolvedValue([]) 
        },
        chat: { create: vi.fn(), findFirst: vi.fn() },
        chatUser: { create: vi.fn() },
        refreshToken: { create: vi.fn().mockResolvedValue({ id: 'tx-refresh-token-id', token: 'tx-refresh-token', expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }) },
        deviceKey: { deleteMany: vi.fn() },
        senderKey: { deleteMany: vi.fn() },
      })
    ),
  }
}));

// Mock password utils - include all exports
vi.mock('../../utils/password', () => ({
  hashPassword: vi.fn().mockResolvedValue('$argon2id$v=19$m=65536,p=4,t=3$mocksalt$mockhash'),
  verifyPassword: vi.fn().mockResolvedValue(true),
  timingSafeDummyVerify: vi.fn().mockResolvedValue(undefined),
  isPasswordStrong: vi.fn((pwd) => {
    const strong = pwd.length >= 8 && /[A-Z]/.test(pwd) && /[a-z]/.test(pwd) && /[0-9]/.test(pwd) && /[^A-Za-z0-9]/.test(pwd);
    return {
      isValid: strong,
      errors: strong ? [] : ['Password too weak'],
    };
  }),
  hashSecret: vi.fn().mockResolvedValue('$argon2id$v=19$m=65536,p=4,t=3$mocksalt$mockhash'),
  generateSecureRandomPassword: vi.fn().mockReturnValue('SecureP@ss123!'),
}));

// Import after mocking
import { prisma } from '../../prisma/client.js';
import { registerUser, loginUser, logoutUser, getUserById } from '../auth.js';
import { verifyPassword, timingSafeDummyVerify } from '../../utils/password.js';

describe('Auth Service - Unit Tests', () => {
  const testUsername = `testuser_${Date.now()}`;
  const testPassword = 'StrongP@ssw0rd123!';
  const testDisplayName = 'Test User';
  const testUserId = 'test-user-id-123';
  const testDeviceId = 'dev_test-device-id';

  beforeEach(() => {
    vi.clearAllMocks();
    
    // Setup default mock responses
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.create).mockResolvedValue(
      makeUser({ id: testUserId, username: testUsername, displayName: testDisplayName }),
    );
    vi.mocked(prisma.device.create).mockResolvedValue(makeDevice({ deviceId: testDeviceId }));
    vi.mocked(prisma.device.findMany).mockResolvedValue([]);
    vi.mocked(prisma.chat.create).mockResolvedValue(makeChat());
    vi.mocked(prisma.chatUser.create).mockResolvedValue(makeChatUser());
    vi.mocked(prisma.refreshToken.create).mockResolvedValue(makeRefreshToken());
  });

  describe('registerUser', () => {
    it('should successfully register a new user with valid credentials', async () => {
      const result = await registerUser(testUsername, testPassword, testDisplayName);
      
      expect(result).toBeDefined();
      expect(result.user).toBeDefined();
      expect(result.user.username).toBe(testUsername);
      expect(result.tokens.accessToken).toBeDefined();
      expect(result.tokens.refreshToken).toBeDefined();
      expect(result.deviceId).toBeDefined();
    });

    it('should reject registration with existing username', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValueOnce(
        makeUser({ id: 'existing-user-id', username: testUsername }),
      );
      
      await expect(registerUser(testUsername, testPassword)).rejects.toThrow('Username already exists');
    });

    it('should reject registration with weak password', async () => {
      const weakPassword = 'weak';
      await expect(registerUser(`newuser_${Date.now()}`, weakPassword)).rejects.toThrow('Password validation failed');
    });
  });

  describe('loginUser', () => {
    it('should reject login with invalid credentials', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      
      await expect(loginUser(testUsername, 'wrongpassword')).rejects.toThrow('Invalid credentials');
    });

    it('F-2: should run dummy argon2 verify for a NON-EXISTENT user (timing oracle fix)', async () => {
      // findUnique defaults to null (see beforeEach) — user does not exist.
      // The dummy verify must run BEFORE the rejection so the missing-user
      // path costs the same KDF time as a wrong password for a real user.
      await expect(loginUser('ghost_user_' + Date.now(), 'wrongpassword')).rejects.toThrow('Invalid credentials');
      expect(timingSafeDummyVerify).toHaveBeenCalledTimes(1);
      expect(timingSafeDummyVerify).toHaveBeenCalledWith('wrongpassword');
    });

    it('F-2: should NOT run dummy verify for an existing user (real verify only)', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(
        makeUser({ id: 'existing-user-id', username: testUsername, displayName: 'Real User' }),
      );
      vi.mocked(verifyPassword).mockResolvedValueOnce(false); // wrong password

      await expect(loginUser(testUsername, 'wrongpassword')).rejects.toThrow('Invalid credentials');
      expect(verifyPassword).toHaveBeenCalledWith('wrongpassword', '$argon2id$v=19$m=65536,p=4,t=3$mocksalt$mockhash');
      expect(timingSafeDummyVerify).not.toHaveBeenCalled();
    });

    it('should handle logout with empty tokenId gracefully', async () => {
      await expect(logoutUser('')).resolves.not.toThrow();
    });
  });

  describe('getUserById', () => {
    it('should return null for non-existent user', async () => {
      vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
      
      const user = await getUserById('non-existent-id');
      expect(user).toBeNull();
    });
  });
});

describe('Auth Service - Security Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.create).mockResolvedValue(
      makeUser({ id: 'test-user-id', username: 'sectest_user', displayName: 'Security Test' }),
    );
    vi.mocked(prisma.device.create).mockResolvedValue(makeDevice({ deviceId: 'dev_sec_test' }));
    vi.mocked(prisma.device.findMany).mockResolvedValue([]);
    vi.mocked(prisma.chat.create).mockResolvedValue(makeChat());
    vi.mocked(prisma.chatUser.create).mockResolvedValue(makeChatUser());
    vi.mocked(prisma.refreshToken.create).mockResolvedValue(makeRefreshToken());
  });

  it('should not expose password in user object', async () => {
    const result = await registerUser('sectest_user', 'StrongP@ssw0rd123!');
    
    // Сервис обязан срезать password наружу: структурная проверка поля.
    expect((result.user as { password?: string }).password).toBeUndefined();
  });

  it('should generate unique device IDs', async () => {
    const result1 = await registerUser('devicetest_user1', 'StrongP@ssw0rd123!');
    vi.mocked(prisma.user.findUnique).mockResolvedValue(
      makeUser({ id: 'existing-user', username: 'devicetest_user1', displayName: 'Device Test' }),
    );
    const result2 = await loginUser('devicetest_user1', 'StrongP@ssw0rd123!', `dev_${crypto.randomUUID()}`);
    
    expect(result1.deviceId).not.toBe(result2.deviceId);
  });
});
