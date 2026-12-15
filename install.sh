#!/usr/bin/env bash
# Installs or updates the Hasad Al-Marifa competition server on Ubuntu.
set -e
# Wrapped so bash reads the whole script before git pull can replace it.
main() {
REPO="https://github.com/am940022-del/hasad-almarifa.git"
DIR=/opt/hasad
[ "$(id -u)" = 0 ] || { echo "Run as root (sudo)."; exit 1; }

if ! command -v node >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y nodejs git
fi
command -v git >/dev/null 2>&1 || apt-get install -y git

if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone --depth 1 "$REPO" "$DIR"
fi
mkdir -p /var/lib/hasad
HM_PORT=$(sed -n 's/^Environment=PORT=//p' /etc/systemd/system/hasad.service 2>/dev/null)
HM_PORT=${HM_PORT:-8080}
[ "$HM_PORT" = 80 ] && HM_PORT=8080  # port 80 is used by another site on this server

if [ ! -f "$DIR/questions.json" ]; then
  command -v openssl >/dev/null 2>&1 || apt-get install -y openssl
  for i in 1 2 3; do
    printf "أدخل كلمة فك الأسئلة: " > /dev/tty
    read -r QPASS < /dev/tty
    if openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$DIR/questions.enc" -out "$DIR/questions.json" -pass pass:"$QPASS" 2>/dev/null; then break; fi
    rm -f "$DIR/questions.json"; echo "كلمة غير صحيحة."
  done
  [ -f "$DIR/questions.json" ] || { echo "تعذّر فك الأسئلة."; exit 1; }
  chmod 600 "$DIR/questions.json"
fi

cat > /etc/systemd/system/hasad.service <<EOF
[Unit]
Description=Hasad Al-Marifa competition
After=network.target

[Service]
ExecStart=$(command -v node) $DIR/server.js
Environment=PORT=$HM_PORT
Environment=HM_DATA=/var/lib/hasad
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable hasad >/dev/null 2>&1
systemctl restart hasad
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q active; then ufw allow "$HM_PORT"/tcp >/dev/null; fi
sleep 2

# Public HTTPS link through a Cloudflare quick tunnel (opens from any phone or network)
if ! command -v cloudflared >/dev/null 2>&1; then
  ARCH=$(dpkg --print-architecture)
  curl -fsSL -o /tmp/cloudflared.deb "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$ARCH.deb"
  dpkg -i /tmp/cloudflared.deb >/dev/null
fi
cat > /etc/systemd/system/hasad-tunnel.service <<TUN
[Unit]
Description=Hasad Al-Marifa public link
After=network-online.target hasad.service

[Service]
ExecStart=$(command -v cloudflared) tunnel --no-autoupdate --url http://localhost:$HM_PORT
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
TUN
systemctl daemon-reload
systemctl enable hasad-tunnel >/dev/null 2>&1
systemctl restart hasad-tunnel
LINK=""
for i in $(seq 1 40); do
  LINK=$(journalctl -u hasad-tunnel --since "-3min" --no-pager 2>/dev/null | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1 || true)
  [ -n "$LINK" ] && break
  sleep 1
done

IP=$(curl -fsS -4 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
ADMIN=$(sed -n 's/.*"admin": *"\([^"]*\)".*/\1/p' /var/lib/hasad/keys.json)
GRADER=$(sed -n 's/.*"grader": *"\([^"]*\)".*/\1/p' /var/lib/hasad/keys.json)
echo
echo "=============================================="
echo " مسابقة حصاد المعرفة تعمل الآن"
echo " الرابط (يفتح من أي جهاز): $LINK"
echo " رابط المصححين:     $LINK/g/$GRADER"
echo " الموقع:            http://$IP:$HM_PORT"
echo " كلمة مرور الإدارة: $ADMIN"
echo " لعرض الرابط لاحقا: bash /opt/hasad/link.sh"
echo "=============================================="
}
main "$@"
exit
