#!/bin/bash
# STP 自动回切代理：运行在主机（腾讯云），crontab 每分钟执行一次。
# 备机守护确认主机恢复后写 /opt/stp/.failback-ready 标记；本脚本从备机拉取全量数据
# 恢复到主机，校验一致后把 Cloudflare A 记录切回主机、恢复主机同步 cron、删除标记。
# 方向为主机主动拉（主机→备机 SSH 已互信），无需备机连入主机。
set -euo pipefail

BACKUP=root@218.244.155.70
PRIMARY_IP=1.15.102.131
SSH_OPTS="-o BatchMode=yes -o ConnectTimeout=10"
BASE=/opt/stp
CF_API=https://api.cloudflare.com/client/v4
TOKEN=$(cat $BASE/scripts/.cf-token)
LOG=/var/log/stp-failback.log
SYNC_CRON='*/10 * * * * flock -n /tmp/stp-sync.lock /opt/stp/scripts/sync-to-backup.sh >> /var/log/stp-sync.log 2>&1'

log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

ssh $SSH_OPTS $BACKUP 'test -f /opt/stp/.failback-ready' || exit 0

cf_content() {
  local Z
  Z=$(curl -s -m 15 "$CF_API/zones?name=siqihan.site" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
  curl -s -m 15 "$CF_API/zones/$Z/dns_records?type=A&name=www.siqihan.site" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['content'])"
}

CUR=$(cf_content)
if [ "$CUR" = "$PRIMARY_IP" ]; then
  ssh $SSH_OPTS $BACKUP 'rm -f /opt/stp/.failback-ready'
  exit 0
fi

curl -s -m 8 http://127.0.0.1:3000/api/health | grep -q '"db":"up"' || { log 'primary unhealthy, skip'; exit 0; }

P=$(grep ^DB_PASSWORD= $BASE/backend/.env | cut -d= -f2-)
N=$(grep ^DB_NAME= $BASE/backend/.env | cut -d= -f2-)

ssh $SSH_OPTS $BACKUP 'P=$(grep ^DB_PASSWORD= /opt/stp/backend/.env | cut -d= -f2-); N=$(grep ^DB_NAME= /opt/stp/backend/.env | cut -d= -f2-); mysqldump -h127.0.0.1 -uroot -p"$P" --single-transaction --routines --triggers --default-character-set=utf8mb4 "$N" | gzip' > /tmp/stp_failback.sql.gz
gzip -t /tmp/stp_failback.sql.gz
[ "$(stat -c%s /tmp/stp_failback.sql.gz)" -gt 10240 ]
[ "$(gunzip -c /tmp/stp_failback.sql.gz | grep -c 'CREATE TABLE')" -gt 0 ]

ssh $SSH_OPTS $BACKUP 'tar -czf - -C /opt/stp/backend uploads' | tar -xzf - -C $BASE/backend

mysql -h127.0.0.1 -uroot -p"$P" -e "DROP DATABASE IF EXISTS \`$N\`; CREATE DATABASE \`$N\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
gunzip -c /tmp/stp_failback.sql.gz | mysql -h127.0.0.1 -uroot -p"$P" "$N"
rm -f /tmp/stp_failback.sql.gz

SQL='SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE(); SELECT COUNT(*) FROM shipping_task'
L=$(ssh $SSH_OPTS $BACKUP "P=\$(grep ^DB_PASSWORD= /opt/stp/backend/.env | cut -d= -f2-); mysql -h127.0.0.1 -uroot -p\"\$P\" tms_vehicle -N -e \"$SQL\"")
R=$(mysql -h127.0.0.1 -uroot -p"$P" "$N" -N -e "$SQL")
[ "$(echo $L)" = "$(echo $R)" ] || { log "verify mismatch: backup=$L primary=$R"; exit 1; }

Z=$(curl -s -m 15 "$CF_API/zones?name=siqihan.site" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
for NAME in siqihan.site www.siqihan.site; do
  RID=$(curl -s -m 15 "$CF_API/zones/$Z/dns_records?type=A&name=$NAME" -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(json.load(sys.stdin)['result'][0]['id'])")
  curl -s -m 15 -X PUT "$CF_API/zones/$Z/dns_records/$RID" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"type\":\"A\",\"name\":\"$NAME\",\"content\":\"$PRIMARY_IP\",\"ttl\":1,\"proxied\":true}" | grep -q '"success":true' || { log "dns switch failed: $NAME"; exit 1; }
done

(crontab -l 2>/dev/null | grep -v sync-to-backup; echo "$SYNC_CRON") | crontab -
ssh $SSH_OPTS $BACKUP 'rm -f /opt/stp/.failback-ready'
log "FAILBACK done: data restored ($R), DNS -> $PRIMARY_IP, sync cron restored"