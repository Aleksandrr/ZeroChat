# CI-фикс: actions/checkout@v4 → @v7 (SHA-256 репозиторий)

## Что случилось

Репозиторий создан в формате объектов Git **SHA-256** (публичный превью GitHub).
Все три воркфлоу (CI / Release / Deploy) падают на первом же шаге
`actions/checkout@v4`:

```
mismatched algorithms: client sha1; server sha256
The process '/usr/bin/git' failed with exit code 128
```

Поддержка SHA-256 появилась в `actions/checkout` v6.0.3
(«Fix checkout init for SHA-256 repositories»), актуальная стабильная — v7.0.1.

## Фикс (локально, из корня репозитория)

```bash
sed -i 's|actions/checkout@v4|actions/checkout@v7|' \
  .github/workflows/ci.yml \
  .github/workflows/release.yml \
  .github/workflows/deploy.yml
git add .github/workflows
git commit -m "ci: bump actions/checkout v4 -> v7 (SHA-256 repo support)"
git push origin main
```

## Перезапуск Release / Deploy (триггер — тег)

На пуш тега GitHub запускает воркфлоу **из коммита самого тега**, поэтому
существующий тег `v1.3.0-build.27` (старый коммит со сломанным checkout@v4)
снова запустит старый воркфлоу. Два варианта:

1. Переставить тег на новый коммит и перезапушить:

   ```bash
   git tag -f v1.3.0-build.27 main
   git push -f origin v1.3.0-build.27
   ```

2. Либо запустить вручную: **Actions → Release → Run workflow**
   (поле `tag` можно оставить пустым — возьмётся тег из файла VERSION).
   То же самое для **Actions → Deploy → Run workflow**.

> Примечание: задеплоиться на хост Deploy сможет только после настройки
> переменных `DEPLOY_HOST` / `DEPLOY_USER` / `DEPLOY_PATH` и секрета
> `DEPLOY_SSH_KEY` в Settings → Secrets and variables → Actions.

## Альтернатива: пересоздать репо в SHA-1

Алгоритм репозитория на GitHub **нельзя сменить после создания**. Формат
SHA-256 сегодня ломает часть экосистемы (actions/checkout < v6.0.3,
старые git < 2.30, libgit2-инструменты, часть API-клиентов). Если
совместимость важнее — репо можно пересоздать в SHA-1 (дефолт) и запушить
заново: история сейчас — один коммит, потерь нет.
