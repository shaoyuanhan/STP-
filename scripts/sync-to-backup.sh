#!/bin/bash
# STP 主备数据同步：主机（腾讯云 1.15.102.131）→ 备机（阿里云 218.244.155.70）
# 由主机 crontab 每 10 分钟执行：全量 dump 推送备机恢复 + uploads 附件同步。
# 备机数据以主机为准整体覆盖，备机平时只读备用，不要单独写数据。
set -euo pipefail

BACKUP_HOST=root@218.244.155.70
APP_DIR=/opt/stp/backend
SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=15"

cd "$APP_DIR"
DB_PASS=$(grep ^DB_PASSWORD= .env | cut -d= -f2-)
DB_NAME=$(grep ^DB_NAME= .env | cut -d= -f2-)

# 防覆盖保护：域名已切到备机时（故障切换期间），主机不得再向备机推旧数据
# 代理模式下 dig 返回 CF 边缘 IP，须用 CF API 读记录里的真实回源 IP
TOKEN=$(cat /opt/stp/scripts/.cf-token)
CF_API=https://api.cloudflare.com/client/v4
Z=$(curl -s -m 15 "$CF_API/zones?name=siqihan.site" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
CUR_IP=$(curl -s -m 15 "$CF_API/zones/$Z/dns_records?type=A&name=www.siqihan.site" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['content'])")
if [ "$CUR_IP" != "1.15.102.131" ]; then
  echo "$(date '+%F %T') skip sync: domain points to ${CUR_IP:-unknown}"
  exit 0
fi

DUMP=/tmp/stp_sync.sql.gz
mysqldump -h127.0.0.1 -uroot -p"$DB_PASS" \
  --single-transaction --routines --triggers --default-character-set=utf8mb4 \
  "$DB_NAME" | gzip > "$DUMP"

# 校验 dump 完整，避免坏包覆盖备库
gzip -t "$DUMP"
[ "$(stat -c%s "$DUMP")" -gt 10240 ]
[ "$(gunzip -c "$DUMP" | grep -c 'CREATE TABLE')" -gt 0 ]

scp -q $SSH_OPTS "$DUMP" "$BACKUP_HOST:/tmp/stp_sync.sql.gz"
tar -czf - -C "$APP_DIR" uploads | ssh $SSH_OPTS "$BACKUP_HOST" 'tar -xzf - -C /opt/stp/backend'

ssh $SSH_OPTS "$BACKUP_HOST" '
  set -e
  P=$(grep ^DB_PASSWORD= /opt/stp/backend/.env | cut -d= -f2-)
  N=$(grep ^DB_NAME= /opt/stp/backend/.env | cut -d= -f2-)
  gzip -t /tmp/stp_sync.sql.gz
  mysql -h127.0.0.1 -uroot -p"$P" -e "DROP DATABASE IF EXISTS \`$N\`; CREATE DATABASE \`$N\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
  gunzip -c /tmp/stp_sync.sql.gz | mysql -h127.0.0.1 -uroot -p"$P" "$N"
  rm -f /tmp/stp_sync.sql.gz
'
rm -f "$DUMP"
echo "$(date '+%F %T') sync ok"