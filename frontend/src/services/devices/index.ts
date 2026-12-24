/**
 * Device Service Module
 *
 * Provides device management functionality:
 * - List all user devices
 * - Remove device (sign out)
 * - Update device name
 * - Generate verification code
 * - Verify device (6-digit code or one-time backup code, P0-1)
 * - Get pending verifications
 * - Backup codes: generate / status
 *
 * @module devices
 */

// Types
export type {
  BackupCodesStatusResponse,
  DeleteDeviceResponse,
  Device,
  DevicesResponse,
  GenerateBackupCodesResponse,
  PendingVerification,
  PendingVerificationsResponse,
  UpdateDeviceNameRequest,
  UpdateDeviceResponse,
  VerificationCodeResponse,
  VerifyBackupCodeResponse,
  VerifyDeviceResponse,
} from './types';
export { DeviceError } from './types';

// API Functions
export {
  generateBackupCodes,
  generateVerificationCode,
  getBackupCodesStatus,
  getDevices,
  getPendingVerifications,
  removeDevice,
  updateDeviceName,
  verifyDevice,
  verifyDeviceWithBackupCode,
} from './api';
