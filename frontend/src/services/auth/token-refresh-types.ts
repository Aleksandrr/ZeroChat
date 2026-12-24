/**
 * Token refresh configuration and event types. Decomposed from
 * services/auth/token-refresh.ts (RULES.md §1.11).
 */

// ==================== Configuration ====================

/**
 * Feature flag для proactive refresh
 */
export const PROACTIVE_TOKEN_REFRESH = import.meta.env['VITE_PROACTIVE_TOKEN_REFRESH'] !== 'false';

/**
 * Конфигурация TokenRefreshManager
 */
export interface TokenRefreshManagerConfig {
  /** За сколько секунд до истечения делать refresh (по умолчанию 60) */
  refreshBufferSeconds: number;
  /** Интервал периодической проверки токена в ms (по умолчанию 30000) */
  checkIntervalMs: number;
  /** Включить proactive refresh (по умолчанию true, зависит от feature flag) */
  enableProactiveRefresh: boolean;
}

export const DEFAULT_CONFIG: TokenRefreshManagerConfig = {
  refreshBufferSeconds: 60,
  checkIntervalMs: 30000,
  enableProactiveRefresh: PROACTIVE_TOKEN_REFRESH,
};

// ==================== Types ====================

/**
 * Обработчики событий TokenRefreshManager
 */
export interface TokenRefreshHandlers {
  /** Вызывается при успешном обновлении токена */
  onTokenRefreshed?: (newToken: string) => void;
  /** Вызывается при ошибке обновления токена */
  onRefreshFailed?: (error: Error) => void;
  /** Вызывается при необходимости редиректа на логин */
  onRedirectToLogin?: () => void;
}

/**
 * Результат refresh операции
 */
export interface RefreshResult {
  success: boolean;
  accessToken?: string;
  error?: Error;
}
