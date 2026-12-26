#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

rm -rf build function.zip
mkdir -p build

pip install -r requirements.txt \
  -t build \
  --platform manylinux2014_x86_64 \
  --only-binary=:all: \
  --python-version 3.11 \
  --break-system-packages

cp handler.py build/

# Очистка ДО упаковки
find build -type d -name "__pycache__" -exec rm -rf {} +
find build -type d -name "tests" -exec rm -rf {} +
find build -type d -name "*.dist-info" -exec rm -rf {} +
find build -type f -name "*.pyc" -delete

# Фиксируем время файлов, чтобы архив был детерминированным (SHA256 не менялся)
find build -exec touch -t 202001010000 {} +

# Упаковываем строго из build
( cd build && zip -9 -qr ../function.zip . )

echo "Built function.zip:"
ls -lh function.zip