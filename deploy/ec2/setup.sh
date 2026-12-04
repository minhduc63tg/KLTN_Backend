#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 EC2 instance for the backend:
# swap, Node.js 22, Caddy (HTTPS), a read-only GitHub deploy key, the code and a systemd service.
# Run as the default "ubuntu" user:  bash setup.sh
set -euo pipefail

REPO_URL="${REPO_URL:-git@github.com:minhduc63tg/KLTN_Backend.git}"
BRANCH="${BRANCH:-main}"
APP_DIR=/opt/kltn/backend
SWAP_SIZE=2G
DEPLOY_KEY="$HOME/.ssh/kltn_deploy"

step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

step "Swap ${SWAP_SIZE} (giúp npm ci / nest build không hết RAM trên máy 1 GB)"
if ! sudo swapon --show | grep -q '/swapfile'; then
  sudo fallocate -l "$SWAP_SIZE" /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi
free -h | sed -n '1,3p'

step "Gói hệ thống"
sudo apt-get update -y
sudo apt-get install -y git curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

step "Node.js 22"
if ! node -v 2>/dev/null | grep -q '^v22\.'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node -v && npm -v

step "Caddy (reverse proxy + HTTPS tự động)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
    | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
    | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi
caddy version

step "Deploy key (chỉ đọc) để kéo code từ GitHub"
mkdir -p "$HOME/.ssh" && chmod 700 "$HOME/.ssh"
[ -f "$DEPLOY_KEY" ] || ssh-keygen -t ed25519 -N '' -C kltn-ec2-deploy -f "$DEPLOY_KEY" >/dev/null
if ! grep -q 'kltn_deploy' "$HOME/.ssh/config" 2>/dev/null; then
  cat >>"$HOME/.ssh/config" <<EOF
Host github.com
  IdentityFile $DEPLOY_KEY
  IdentitiesOnly yes
  StrictHostKeyChecking accept-new
EOF
  chmod 600 "$HOME/.ssh/config"
fi

step "Thư mục ứng dụng ${APP_DIR}"
sudo mkdir -p /opt/kltn
sudo chown "$USER:$USER" /opt/kltn

if [ ! -d "$APP_DIR/.git" ]; then
  echo
  echo "Thêm khóa công khai dưới đây vào GitHub: repo KLTN_Backend > Settings > Deploy keys > Add deploy key"
  echo "(Title: kltn-ec2, KHÔNG tick 'Allow write access'):"
  echo
  cat "$DEPLOY_KEY.pub"
  echo
  until git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR" 2>/dev/null; do
    read -r -p "Chưa clone được repo. Thêm deploy key xong thì nhấn Enter để thử lại (Ctrl+C để dừng)... "
  done
fi
echo "Code: $APP_DIR ($(git -C "$APP_DIR" log -1 --format='%h %s'))"

step "Dịch vụ systemd kltn-backend"
sed "s/__USER__/$USER/g" "$APP_DIR/deploy/ec2/kltn-backend.service" \
  | sudo tee /etc/systemd/system/kltn-backend.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable kltn-backend >/dev/null

step "Lệnh tắt kltn-deploy"
sudo tee /usr/local/bin/kltn-deploy >/dev/null <<EOF
#!/usr/bin/env bash
exec bash $APP_DIR/deploy/ec2/deploy.sh "\$@"
EOF
sudo chmod 755 /usr/local/bin/kltn-deploy

cat <<EOF

Cài đặt xong. Việc tiếp theo (xem deploy/ec2/README.md, bước 5-6):
  1. Chép file .env vào  $APP_DIR/.env   (rồi: chmod 600 $APP_DIR/.env)
  2. Chép thư mục pki vào $APP_DIR/pki
  3. Chạy:  kltn-deploy
EOF
