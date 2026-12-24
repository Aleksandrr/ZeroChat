import { zodResolver } from '@hookform/resolvers/zod';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { Eye, EyeOff, KeyRound, Loader2, Lock, User } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';

import { DeviceVerification } from '@/components/devices';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
} from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@/components/ui/tabs';
import { useAuth } from '@/contexts';
import { t } from '@/i18n';
import {
  type LoginInput,
  loginSchema,
  passwordRequirements,
  type RegisterInput,
  registerSchema,
} from '@/lib/validation';
import { getDeviceId, getRegistrationMode } from '@/services/auth';
import { consumePendingReturnUrl } from '@/services/auth/return-url';

export function AuthPage() {
  const navigate = useNavigate();
  const router = useRouter();
  const { login, register, setDeviceVerified, user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'login' | 'register'>('login');
  const [pendingDeviceId, setPendingDeviceId] = useState<string | null>(null);

  // Куда вернуться после успешного входа: сохранённый deep-link
  // (инвайт-ссылка, №63) или главный экран.
  const navigateAfterAuth = async (): Promise<void> => {
    const pending = consumePendingReturnUrl();
    if (pending) {
      router.history.push(pending);
      return;
    }
    await navigate({ to: '/' });
  };

  // Server registration mode: 'invite' renders the invite-code field.
  // null = still loading (field hidden until we know — avoids a flash of
  // a required-looking field on open-registration servers).
  const [registrationMode, setRegistrationMode] = useState<'invite' | 'open' | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRegistrationMode()
      .then((mode) => {
        if (!cancelled) setRegistrationMode(mode);
      })
      .catch(() => {
        // Registration-status probe failed — treated as 'open' upstream;
        // surface nothing: the register call itself will show the error.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Состояния для показа/скрытия пароля
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // Login form
  const {
    register: registerLoginField,
    handleSubmit: handleLoginSubmit,
    formState: { errors: loginErrors, isSubmitting: isLoginSubmitting },
    reset: resetLoginForm,
  } = useForm<LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      username: '',
      password: '',
    },
  });

  // Register form
  const {
    register: registerRegisterField,
    handleSubmit: handleRegisterSubmit,
    formState: { errors: registerErrors, isSubmitting: isRegisterSubmitting },
    watch: watchRegister,
    reset: resetRegisterForm,
  } = useForm<RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      username: '',
      displayName: '',
      password: '',
      confirmPassword: '',
      inviteCode: '',
    },
  });

  const passwordValue = watchRegister('password');

   // Обработчик входа
   const onLoginSubmit = async (data: LoginInput) => {
     setError(null);
     try {
       const needsVerification = await login({ username: data.username, password: data.password });

       if (needsVerification) {
         // Получаем deviceId из localStorage
         const deviceId = getDeviceId();
         if (deviceId) {
           setPendingDeviceId(deviceId);
         }
         return; // Stay on verification page
       }

       await navigateAfterAuth();
     } catch (err) {
       const errorMessage = err instanceof Error ? err.message : t('auth.login.failed');
       setError(errorMessage);
     }
   };

   // Обработчик регистрации
   const onRegisterSubmit = async (data: RegisterInput) => {
     setError(null);
     // Invite-only servers reject the request without a code — check
     // client-side first for an immediate, friendly error.
     if (registrationMode === 'invite' && !data.inviteCode?.trim()) {
       setError(t('auth.register.inviteRequired'));
       return;
     }
     try {
       await register({
         username: data.username,
         password: data.password,
         displayName: data.displayName || undefined,
         ...(registrationMode === 'invite' && data.inviteCode?.trim()
           ? { inviteCode: data.inviteCode.trim() }
           : {}),
       });
       await navigateAfterAuth();
     } catch (err) {
       const errorMessage = err instanceof Error ? err.message : t('auth.register.failed');
       setError(errorMessage);
     }
   };

  // Сброс форм при переключении табов
  const handleTabChange = (value: string) => {
    setActiveTab(value as 'login' | 'register');
    setError(null);
    if (value === 'login') {
      resetRegisterForm();
    } else {
      resetLoginForm();
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background theme-transition p-4 sm:p-6">
      <Card className="w-full max-w-md shadow-xl border-0 bg-card/80 backdrop-blur-sm">
        <CardHeader className="text-center">
          <div className="flex justify-center mb-3">
            <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center">
              <span className="text-xl font-bold text-primary">Z</span>
            </div>
          </div>
          <h1 className="text-xl font-semibold">ZeroChat</h1>
          <p className="text-sm text-muted-foreground">
            {t('auth.subtitle')}
          </p>
        </CardHeader>

        <CardContent>
          {error && (
            <div className="mb-4 p-3 rounded bg-destructive/10 text-destructive text-sm">
              {error}
            </div>
          )}
          
           {/* Экран верификации устройства */}
           {pendingDeviceId && user ? (
             <DeviceVerification
               userId={user.id}
               deviceId={pendingDeviceId}
               onVerified={async () => {
                 await setDeviceVerified();
                 setPendingDeviceId(null);
                 await navigateAfterAuth();
               }}
               onCancel={() => {
                 setPendingDeviceId(null);
                 setError(t('auth.verification.rejected'));
               }}
             />
          ) : (
          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="w-full"
          >
            <TabsList className="grid w-full grid-cols-2 mb-4">
              <TabsTrigger value="login">{t('auth.tab.login')}</TabsTrigger>
              <TabsTrigger value="register">{t('auth.tab.register')}</TabsTrigger>
            </TabsList>

            {/* Форма входа */}
            <TabsContent value="login" className="mt-2">
              <form onSubmit={handleLoginSubmit(onLoginSubmit)} className="flex flex-col space-y-4">
                <FormField htmlFor="login-username" label={t('auth.login.usernameLabel')} error={loginErrors.username?.message}>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="login-username"
                      type="text"
                      placeholder={t('auth.login.usernamePlaceholder')}
                      className="pl-10"
                      aria-invalid={!!loginErrors.username}
                      {...registerLoginField('username')}
                      disabled={isLoginSubmitting}
                    />
                  </div>
                </FormField>

                <FormField htmlFor="login-password" label={t('auth.login.passwordLabel')} error={loginErrors.password?.message}>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder={t('auth.login.passwordPlaceholder')}
                      className="pl-10 pr-10"
                      aria-invalid={!!loginErrors.password}
                      {...registerLoginField('password')}
                      disabled={isLoginSubmitting}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? t('access.hidePassword') : t('access.showPassword')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                </FormField>

                <Button type="submit" className="w-full" disabled={isLoginSubmitting}>
                  {isLoginSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {t('auth.login.submitting')}
                    </>
                  ) : (
                    t('auth.login.submit')
                  )}
                </Button>
              </form>
            </TabsContent>

            {/* Форма регистрации */}
            <TabsContent value="register" className="mt-2">
              <form onSubmit={handleRegisterSubmit(onRegisterSubmit)} className="flex flex-col space-y-4">
                {registrationMode === 'invite' && (
                  <FormField htmlFor="invite-code" label={t('auth.register.inviteLabel')} error={registerErrors.inviteCode?.message}>
                    <div className="relative">
                      <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      <Input
                        id="invite-code"
                        type="text"
                        placeholder={t('auth.register.invitePlaceholder')}
                        className="pl-10"
                        autoComplete="off"
                        aria-invalid={!!registerErrors.inviteCode}
                        {...registerRegisterField('inviteCode')}
                        disabled={isRegisterSubmitting}
                      />
                    </div>
                  </FormField>
                )}
                <FormField htmlFor="reg-username" label={t('auth.register.usernameLabel')} error={registerErrors.username?.message}>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="reg-username"
                      type="text"
                      placeholder={t('auth.register.usernamePlaceholder')}
                      className="pl-10"
                      aria-invalid={!!registerErrors.username}
                      {...registerRegisterField('username')}
                      disabled={isRegisterSubmitting}
                    />
                  </div>
                </FormField>

                <FormField htmlFor="displayName" label={t('auth.register.displayNameLabel')} error={registerErrors.displayName?.message}>
                  <div className="relative">
                    <User className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="displayName"
                      type="text"
                      placeholder={t('auth.register.displayNamePlaceholder')}
                      className="pl-10"
                      aria-invalid={!!registerErrors.displayName}
                      {...registerRegisterField('displayName')}
                      disabled={isRegisterSubmitting}
                    />
                  </div>
                </FormField>

                <FormField
                  htmlFor="reg-password"
                  label={t('auth.register.passwordLabel')}
                  error={registerErrors.password?.message}
                  hideHintOnError={false}
                  hint={
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground font-medium">{t('auth.register.passwordRequirementsTitle')}</p>
                      <div className="grid grid-cols-2 gap-1">
                        {passwordRequirements.map((req, index) => (
                          <div
                            key={index}
                            className={`flex items-center gap-1 ${
                              passwordValue && passwordValue.length > 0
                                ? req.test(passwordValue)
                                  ? 'text-success'
                                  : 'text-destructive'
                                : 'text-muted-foreground'
                            }`}
                          >
                            <span className="w-3 h-3 rounded-full border flex items-center justify-center text-[8px]">
                              {passwordValue && passwordValue.length > 0 && req.test(passwordValue) ? '✓' : '○'}
                            </span>
                            {req.message}
                          </div>
                        ))}
                      </div>
                    </div>
                  }
                >
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="reg-password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder={t('auth.register.passwordPlaceholder')}
                      className="pl-10 pr-10"
                      aria-invalid={!!registerErrors.password}
                      {...registerRegisterField('password')}
                      disabled={isRegisterSubmitting}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      aria-label={showPassword ? t('access.hidePassword') : t('access.showPassword')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                </FormField>

                <FormField htmlFor="confirm-password" label={t('auth.register.confirmPasswordLabel')} error={registerErrors.confirmPassword?.message}>
                  <div className="relative">
                    <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                    <Input
                      id="confirm-password"
                      type={showConfirmPassword ? 'text' : 'password'}
                      placeholder={t('auth.register.confirmPasswordPlaceholder')}
                      className="pl-10 pr-10"
                      aria-invalid={!!registerErrors.confirmPassword}
                      {...registerRegisterField('confirmPassword')}
                      disabled={isRegisterSubmitting}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      aria-label={showConfirmPassword ? t('access.hidePassword') : t('access.showPassword')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {showConfirmPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    </button>
                  </div>
                </FormField>

                <Button type="submit" className="w-full" disabled={isRegisterSubmitting}>
                  {isRegisterSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {t('auth.register.submitting')}
                    </>
                  ) : (
                    t('auth.register.submit')
                  )}
                </Button>
              </form>
            </TabsContent>
          </Tabs>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
