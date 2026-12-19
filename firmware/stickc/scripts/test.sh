#!/bin/sh
# ハードウェアに依らない部分（include/logic.hpp）を、この PC の C++ コンパイラでテストする。
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
# Xcode の SDK があればそれを使う（単体の Command Line Tools の SDK と、選ばれたリンカーが合わないことがあるため）
if [ "$(uname -s)" = Darwin ] && [ -d /Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk ]; then
  set -- -isysroot /Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk
else
  set --
fi
${CXX:-c++} "$@" -std=c++17 -Wall -Wextra -Werror -pedantic -g \
  -fsanitize=address,undefined -fno-omit-frame-pointer -Iinclude \
  src/logic.cpp test/test_logic.cpp -o build/test_logic
./build/test_logic
