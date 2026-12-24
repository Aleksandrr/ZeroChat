# Релиз-протокол и CI-ворота
Статус:      done (закрыт: итерация #31, см. docs/project/rules-audit.md)
Проблема:    правила §10/§11 требуют измеримого релизного процесса, которого
             нет: версии живут в метках архивов, бюджеты производительности
             не измеряются, SBOM не генерируется, CI отсутствует (ворота
             гоняются вручную агентом), deploy.sh не имеет CI-режима.
Предложение: (1) файл VERSION (MAJOR.MINOR.PATCH+build.N, §11.1) + CHANGELOG;
             (2) SBOM CycloneDX на релиз (syft или npm sbom-генератор, §7.6);
             (3) GitHub Actions: lint+tsc+vitest+build+audit на PR/push
             (§11.3, workflows есть в карантине параллельной линии —
             взять за основу после ревью); (4) Lighthouse-бюджеты CWV и
             бандла в CI (§10.4); (5) deploy.sh --non-interactive для CI
             и --guide-мастер (§11.2); (6) пин docker-образов по digest
             (§7.5); (7) HEALTHCHECK в оба Dockerfile.
Охват:       VERSION, CHANGELOG, .github/workflows/, scripts/collect-release-
             archives.sh (SBOM-шаг), deploy.sh (флаги), Dockerfile'ы.
Риски:       CI-раннер без сети не поднимет semgrep/zap — оставить
             опциональными шагами; VERSION требует решения о стартовой
             версии (L3 — утверждение владельцем).
Альтернативы: продолжать ручные ворота — отклонено: среда регулярно теряет
             состояние, воспроизводимость важнее; внешний CI-сервис —
             отклонено: репозиторий приватный, GitHub Actions достаточно.
