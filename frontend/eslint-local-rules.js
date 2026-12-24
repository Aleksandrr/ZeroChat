// frontend/eslint-local-rules.js
//
// Локальные правила ESLint (план 004, RULES.md §6.4). Подключаются
// плоским конфигом eslint.config.js как плагин 'local'.
//
// Почему AST, а не grep: строки в коде прячутся в \u-эскейпах
// ({'\u0421\u043b\u043e\u0432\u043e'}), шаблонных литералах и JSX-тексте;
// AST-обход ловит их все и НЕ ловит комментарии — grep не может ни того,
// ни другого.

const CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Кириллические строки UI вне словаря src/i18n — запрещены (§6.4). */
export const noCyrillicOutsideDictionary = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Кириллические строки интерфейса допустимы только в словаре src/i18n (RULES.md §6.4, план 004)',
    },
    schema: [],
    messages: {
      cyrillicLiteral:
        'Кириллица вне словаря i18n: "{{snippet}}" — перенесите строку в src/i18n/ru.ts и обратитесь через t()/tPlural() (RULES.md §6.4)',
    },
  },
  create(context) {
    const check = (node, value) => {
      if (typeof value === 'string' && CYRILLIC_RE.test(value)) {
        context.report({
          node,
          messageId: 'cyrillicLiteral',
          data: { snippet: value.slice(0, 48) },
        });
      }
    };
    return {
      // '...', "\u0421\u043b..." и JSX-атрибуты
      Literal: (node) => check(node, node.value),
      // Текст между JSX-тегами
      JSXText: (node) => check(node, node.value),
      // Части шаблонных литералов (`...`)
      TemplateElement: (node) => check(node, node.value && node.value.cooked),
    };
  },
};
