# Strict-типизация сигнального слоя
Статус:      done (закрыт: итерация #29, см. docs/project/rules-audit.md)
Проблема:    ~57 `any` и 7 файлов с `@ts-nocheck` в `frontend/src/lib/signal/**`
             и `signal.worker.ts` — криптографически критичный код компилируется
             без проверки типов (нарушение RULES.md §3.1/§3.6 и прил. А).
             Историческая причина — слабые типы signal-wasm 0.2 при миграции
             на 0.6 (документировано в docs/lib), но с тех пор API стабилен.
Предложение: поэтапно: (1) снять @ts-nocheck по одному файлу, чиня типы
             по фактическим сигнатурам signal-wasm 0.6 (конспект —
             docs/lib/signal-wasm-0.6-migration.md); (2) заменить `any`
             на discriminated unions/типы WasmDecryptResult; (3) включить
             no-explicit-any=error для слоя (убрать override в eslint);
             (4) включить exactOptionalPropertyTypes во frontend tsconfig;
             (5) типизировать моки auth.test.ts (vi.mocked<>);
             (6) payload: any в ws/handler/permissions.ts → интерфейс.
Охват:       frontend/src/lib/signal/**, workers/signal.worker.ts,
             backend/src/ws/handler/permissions.ts, тестовые моки.
             НЕ входит: рефакторинг логики шифрования — только типы.
Риски:       типовые правки могут вскрыть реальные баги слой-интеропа
             (это ценность, но требует полного прогона E2EE-тестов);
             риск регресса крипто-путей — мигрировать по файлу, ворота
             после каждого.
Альтернативы: оставить как есть (осознанный duck-typing) — отклонено:
             §3.1 не делает исключений для крипто-слоя, а цена ошибки
             тут максимальна; полный rewrite слоя — отклонено: YAGNI.
