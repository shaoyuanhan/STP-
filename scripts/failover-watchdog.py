#!/usr/bin/env python3
# STP 自动故障切换守护：运行在备机（阿里云），crontab 每分钟执行一次。
# 主机连续 3 次健康检查失败 → Cloudflare A 记录切到备机（主机同步脚本自带 DNS 方向保护，不会覆盖备机数据）；
# 主机恢复连续 5 次健康 → 写 .failback-ready 标记，由主机上的 failback-agent.sh 拉取备机数据恢复后切回 DNS；
# 守护观察到 DNS 已回指主机且主机健康 → 复位为主机模式。
# Token 存 .cf-token（chmod 600，不入库）。
import json
import os
import subprocess
import time
import urllib.request

PRIMARY_IP = '1.15.102.131'
BACKUP_IP = '218.244.155.70'
DOMAIN = 'siqihan.site'
NAMES = {DOMAIN, 'www.' + DOMAIN}
CF_API = 'https://api.cloudflare.com/client/v4'
BASE = '/opt/stp'
STATE_FILE = BASE + '/scripts/.failover-state.json'
TOKEN_FILE = BASE + '/scripts/.cf-token'
FLAG_FILE = BASE + '/.failback-ready'
LOG_FILE = '/var/log/stp-failover.log'
FAIL_THRESHOLD = 3
RECOVER_THRESHOLD = 5


def log(msg):
    line = time.strftime('%Y-%m-%d %H:%M:%S') + ' ' + msg
    with open(LOG_FILE, 'a') as f:
        f.write(line + '\n')


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except Exception:
        return {'mode': 'primary', 'fail_count': 0, 'ok_count': 0}


def save_state(st):
    with open(STATE_FILE, 'w') as f:
        json.dump(st, f)


def primary_healthy():
    try:
        with urllib.request.urlopen('http://%s/api/health' % PRIMARY_IP, timeout=8) as r:
            body = r.read().decode()
        return '"ok":true' in body and '"db":"up"' in body
    except Exception:
        return False


def current_dns_ip():
    try:
        zone = cf_request('GET', '/zones?name=' + DOMAIN)[0]['id']
        rec = cf_request('GET', '/zones/%s/dns_records?type=A&name=www.%s' % (zone, DOMAIN))[0]
        return rec['content']
    except Exception:
        return ''


def cf_request(method, path, payload=None):
    with open(TOKEN_FILE) as f:
        token = f.read().strip()
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(CF_API + path, data=data, method=method,
                                 headers={'Authorization': 'Bearer ' + token,
                                          'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=20) as r:
        d = json.loads(r.read().decode())
    if not d.get('success'):
        raise RuntimeError('cloudflare api %s %s: %s' % (method, path, d.get('errors')))
    return d['result']


def set_dns(ip):
    zone = cf_request('GET', '/zones?name=' + DOMAIN)[0]['id']
    records = cf_request('GET', '/zones/%s/dns_records?type=A&per_page=100' % zone)
    changed = 0
    for rec in records:
        if rec['name'] in NAMES:
            cf_request('PUT', '/zones/%s/dns_records/%s' % (zone, rec['id']),
                       {'type': 'A', 'name': rec['name'], 'content': ip, 'ttl': 1, 'proxied': True})
            changed += 1
    if changed < len(NAMES):
        raise RuntimeError('expect %d A records, updated %d' % (len(NAMES), changed))
    log('DNS %s -> %s (proxied)' % (','.join(sorted(NAMES)), ip))


def main():
    st = load_state()
    healthy = primary_healthy()

    if st['mode'] == 'primary':
        if healthy:
            st['fail_count'] = 0
        else:
            st['fail_count'] += 1
            log('primary health FAIL (%d/%d)' % (st['fail_count'], FAIL_THRESHOLD))
            if st['fail_count'] >= FAIL_THRESHOLD:
                set_dns(BACKUP_IP)
                st = {'mode': 'backup', 'fail_count': 0, 'ok_count': 0}
                log('FAILOVER: traffic switched to backup %s' % BACKUP_IP)
    else:
        if healthy:
            st['ok_count'] += 1
            if (st['ok_count'] >= RECOVER_THRESHOLD
                    and not st.get('failback_requested')
                    and not os.path.exists(FLAG_FILE)):
                with open(FLAG_FILE, 'w') as f:
                    f.write(time.strftime('%Y-%m-%d %H:%M:%S') + '\n')
                st['failback_requested'] = True
                log('failback requested: flag written, waiting for primary agent')
        else:
            st['ok_count'] = 0
        if healthy and current_dns_ip() == PRIMARY_IP:
            st = {'mode': 'primary', 'fail_count': 0, 'ok_count': 0}
            log('FAILBACK COMPLETE: DNS back to primary %s' % PRIMARY_IP)

    save_state(st)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        log('WATCHDOG ERROR: %s' % e)
        import sys
        sys.exit(1)