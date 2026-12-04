#!/usr/bin/env bash
# Pulls the latest code, builds, migrates, restarts the backend and points Caddy (HTTPS) at
# this instance's current public address.
#   kltn-deploy                 full deploy
#   kltn-deploy --domain-only   only refresh the HTTPS address (after the public IP changed)
# Use your own domain instead of <ip>.sslip.io:  DOMAIN=api.example.com kltn-deploy
set -euo pipefail

APP_DIR=/opt/kltn/backend
BRANCH="${BRANCH:-main}"
API_PREFIX=api/v1

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mLỗi: %s\033[0m\n' "$*" >&2; exit 1; }

public_ip() {
  local token ip
  token=$(curl -fsS -m 3 -X PUT http://169.254.169.254/latest/api/token \
    -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' 2>/dev/null || true)
  ip=$(curl -fsS -m 3 -H "X-aws-ec2-metadata-token: $token" \
    http://169.254.169.254/latest/meta-data/public-ipv4 2>/dev/null || true)
  [ -n "$ip" ] || ip=$(curl -fsS -m 5 https://checkip.amazonaws.com | tr -d '[:space:]')
  echo "$ip"
}

configure_caddy() {
  local domain="${DOMAIN:-}"
  if [ -z "$domain" ]; then
    local ip
    ip=$(public_ip)
    [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Không xác định được IP công khai của máy."
    domain="${ip//./-}.sslip.io"
  fi
  local caddyfile
  caddyfile=$(printf '%s {\n\treverse_proxy 127.0.0.1:3000\n}\n' "$domain")
  if [ "$(sudo cat /etc/caddy/Caddyfile 2>/dev/null)" != "${caddyfile%$'\n'}" ]; then
    echo "$caddyfile" | sudo tee /etc/caddy/Caddyfile >/dev/null
    sudo systemctl restart caddy
  else
    sudo systemctl is-active --quiet caddy || sudo systemctl start caddy
  fi
  DEPLOYED_DOMAIN="$domain"
}

check_public() {
  local url="https://$DEPLOYED_DOMAIN/$API_PREFIX/health"
  step "Kiểm tra qua HTTPS: $url (lần đầu Caddy cần ~10-60 s để lấy chứng chỉ)"
  for _ in $(seq 1 30); do
    if curl -fsS -m 10 "$url" >/dev/null 2>&1; then
      echo "OK"
      cat <<EOF

Backend đang chạy tại:  https://$DEPLOYED_DOMAIN/$API_PREFIX
Đặt trên Vercel (frontend) rồi Redeploy:
  VITE_API_BASE_URL=https://$DEPLOYED_DOMAIN/$API_PREFIX
EOF
      return 0
    fi
    sleep 5
  done
  die "Chưa truy cập được qua HTTPS. Xem: sudo journalctl -u caddy -n 50 --no-pager (security group đã mở cổng 80, 443 chưa?)"
}

if [ "${1:-}" = "--domain-only" ]; then
  configure_caddy
  check_public
  exit 0
fi

[ -d "$APP_DIR/.git" ] || die "Chưa có code ở $APP_DIR. Chạy setup.sh trước."
cd "$APP_DIR"
[ -f .env ] || die "Thiếu $APP_DIR/.env (xem deploy/ec2/backend.env.example)."
[ -f pki/root-ca.crt ] || die "Thiếu $APP_DIR/pki/root-ca.crt (chép thư mục pki giống trên Render)."
grep -q '^TRUST_PROXY=loopback' .env || echo "Cảnh báo: .env nên có TRUST_PROXY=loopback (backend chạy sau Caddy)."
chmod 600 .env

step "Kéo code mới nhất (nhánh $BRANCH)"
git fetch origin "$BRANCH"
git checkout -q "$BRANCH"
git pull --ff-only origin "$BRANCH"
git log -1 --format='%h %s'

step "Cài thư viện, build"
npm ci --include=dev --no-audit --no-fund
npx prisma generate
npm run build

step "Áp dụng migration (không đổi gì nếu Render đã chạy migration này)"
npx prisma migrate deploy

step "Khởi động lại backend"
sudo systemctl restart kltn-backend
for _ in $(seq 1 30); do
  curl -fsS -m 3 "http://127.0.0.1:3000/$API_PREFIX/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS -m 3 "http://127.0.0.1:3000/$API_PREFIX/health" >/dev/null \
  || die "Backend không khởi động. Xem: sudo journalctl -u kltn-backend -n 100 --no-pager"
echo "Backend OK trên cổng 3000"

step "Cấu hình HTTPS (Caddy)"
configure_caddy
check_public
