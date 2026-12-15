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

NEED=0
[ ! -f "$DIR/questions.json" ] || [ "$DIR/questions.enc" -nt "$DIR/questions.json" ] && NEED=1
[ -f "$DIR/staff.enc" ] && { [ ! -f "$DIR/staff.json" ] || [ "$DIR/staff.enc" -nt "$DIR/staff.json" ]; } && NEED=1
if [ "$NEED" = 1 ]; then
  command -v openssl >/dev/null 2>&1 || apt-get install -y openssl
  OK=0
  for i in 1 2 3; do
    printf "أدخل كلمة فك الأسئلة: " > /dev/tty
    read -r QPASS < /dev/tty
    if openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$DIR/questions.enc" -out "$DIR/questions.tmp" -pass pass:"$QPASS" 2>/dev/null \
       && node -e "JSON.parse(require('fs').readFileSync('$DIR/questions.tmp','utf8'))" 2>/dev/null; then
      mv "$DIR/questions.tmp" "$DIR/questions.json"; chmod 600 "$DIR/questions.json"; OK=1
      if [ -f "$DIR/staff.enc" ] && openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$DIR/staff.enc" -out "$DIR/staff.tmp" -pass pass:"$QPASS" 2>/dev/null; then
        mv "$DIR/staff.tmp" "$DIR/staff.json"; chmod 600 "$DIR/staff.json"
      fi
      break
    fi
    rm -f "$DIR/questions.tmp" "$DIR/staff.tmp"; echo "كلمة غير صحيحة."
  done
  [ "$OK" = 1 ] || [ -f "$DIR/questions.json" ] || { echo "تعذّر فك الأسئلة."; exit 1; }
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

# Public HTTPS link: the site name proxied to this server by Caddy (see README)
systemctl disable --now hasad-tunnel >/dev/null 2>&1 || true
LINK=$(grep -rhoE '^hasad\.[a-z0-9.-]+' /opt/*/deploy/Caddyfile* 2>/dev/null | head -1)
[ -n "$LINK" ] && LINK="https://$LINK"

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
