#!/usr/bin/env bash
# Установка «мозга» в Obsidian vault.
# Использование: ./install.sh /путь/к/vault
set -euo pipefail

VAULT="${1:-}"
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -z "$VAULT" ]; then
  echo "Использование: $0 /путь/к/obsidian-vault" >&2
  exit 1
fi
if [ ! -d "$VAULT" ]; then
  echo "Нет такой папки: $VAULT" >&2
  exit 1
fi
if [ ! -d "$VAULT/.obsidian" ]; then
  echo "Внимание: в $VAULT нет .obsidian — это точно хранилище Obsidian?"
  read -r -p "Продолжить? [y/N] " answer
  [ "$answer" = "y" ] || [ "$answer" = "Y" ] || exit 1
fi

mkdir -p "$VAULT/.claude"
cp -R "$SRC/.claude/commands" "$SRC/.claude/skills" "$SRC/.claude/scripts" "$VAULT/.claude/"

if [ -f "$VAULT/.claude/settings.json" ]; then
  echo "settings.json уже есть — оставляю как есть, образец: $SRC/.claude/settings.json"
else
  cp "$SRC/.claude/settings.json" "$VAULT/.claude/settings.json"
fi

if [ -f "$VAULT/CLAUDE.md" ]; then
  cp "$VAULT/CLAUDE.md" "$VAULT/CLAUDE.md.bak"
  echo "Старый CLAUDE.md сохранён как CLAUDE.md.bak"
fi
cp "$SRC/CLAUDE.md" "$VAULT/CLAUDE.md"

mkdir -p "$VAULT/templates"
cp -n "$SRC"/templates/*.md "$VAULT/templates/" 2>/dev/null || true

for dir in 00-Inbox 10-Notes 20-Projects 30-Areas 40-Resources 50-Archive Journal MOC; do
  mkdir -p "$VAULT/$dir"
done

echo
echo "Готово. Дальше:"
echo "  cd \"$VAULT\" && claude"
echo "  /capture мысль   — быстрый захват"
echo "  /daily           — заметка дня"
echo "  /ask вопрос      — спросить у базы"
