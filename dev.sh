#!/usr/bin/env bash
# ============================================================
# dev.sh — 一键重启前后端开发服务器
# 功能：终止旧进程 → 构建依赖 → 并行启动前后端 → 打印地址
# ============================================================

set -e

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

# ── 颜色 ──────────────────────────────────────────────
CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

info()  { echo -e "${CYAN}[INFO]${NC}  $1"; }
ok()    { echo -e "${GREEN}[OK]${NC}    $1"; }
warn()  { echo -e "${YELLOW}[WARN]${NC}  $1"; }
fail()  { echo -e "${RED}[FAIL]${NC}  $1"; }

# ── 1. 终止已有进程 ──────────────────────────────────
info "正在终止旧的前后端进程..."

# 杀掉之前的 vite / tsx watch 进程（匹配当前项目路径以防误杀）
pkill -f "tsx watch.*apps/server/src" 2>/dev/null && ok "已停止后端服务" || warn "未发现运行中的后端服务"
pkill -f "vite.*apps/web" 2>/dev/null          && ok "已停止前端服务" || warn "未发现运行中的前端服务"

# 等待端口释放（最多等 5 秒）
for port in 3000 5173; do
  for i in $(seq 1 5); do
    if ! lsof -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
done

# ── 2. 构建依赖包 ────────────────────────────────────
info "正在构建依赖包（config / contracts / db）..."
pnpm --filter @albumvault/config build
pnpm --filter @albumvault/contracts build
pnpm --filter @albumvault/db build
ok "依赖包构建完成"

# ── 3. 并行启动前后端 ────────────────────────────────
info "正在启动开发服务器..."

# 后端（tsx watch 自动监听文件变化重载）
pnpm --filter @albumvault/server dev &
SERVER_PID=$!

# 前端（vite dev）
pnpm --filter @albumvault/web dev &
WEB_PID=$!

# ── 4. 等待服务就绪 + 打印地址 ──────────────────────
echo ""

# 等后端启动
for i in $(seq 1 30); do
  if curl -sfo /dev/null http://localhost:3000/api/v1/health 2>/dev/null; then
    ok "后端服务已启动 → ${CYAN}http://localhost:3000${NC}"
    break
  fi
  sleep 1
done

# 等前端启动
for i in $(seq 1 30); do
  if curl -sfo /dev/null http://localhost:5173/ 2>/dev/null; then
    ok "前端服务已启动 → ${CYAN}http://localhost:5173${NC}"
    break
  fi
  sleep 1
done

echo ""
info "═══════════════════════════════════════════════"
info "  打开浏览器访问前端地址："
info "  ${GREEN}http://localhost:5173${NC}"
info "  后端 API 地址："
info "  ${CYAN}http://localhost:3000${NC}"
info "═══════════════════════════════════════════════"
echo ""

# ── 5. 等待子进程（按 Ctrl+C 同时终止前后端） ──────
trap 'info "正在关闭服务..."; kill $SERVER_PID $WEB_PID 2>/dev/null; ok "已关闭"; exit 0' SIGINT SIGTERM

wait $SERVER_PID $WEB_PID
