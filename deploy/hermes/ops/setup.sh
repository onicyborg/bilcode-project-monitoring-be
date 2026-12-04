#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
install -d -m 0755 /usr/local/lib/hermes-ops
install -m 0644 host.py client.py whatsapp.py /usr/local/lib/hermes-ops/
install -d -m 0700 /var/lib/hermes-ops
install -d -m 0755 /run/hermes-ops
cat >/etc/systemd/system/hermes-ops.service <<'UNIT'
[Unit]
Description=Allowlisted VPS operations for Hermes Telegram
After=docker.service
Requires=docker.service
[Service]
Type=simple
RuntimeDirectory=hermes-ops
RuntimeDirectoryMode=0755
RuntimeDirectoryPreserve=yes
ExecStartPre=/usr/bin/install -m 0644 /usr/local/lib/hermes-ops/client.py /run/hermes-ops/client.py
ExecStart=/usr/bin/python3 /usr/local/lib/hermes-ops/host.py
Restart=on-failure
[Install]
WantedBy=multi-user.target
UNIT
cat >/etc/systemd/system/hermes-ops-alerts.service <<'UNIT'
[Unit]
Description=Hermes Telegram VPS health alerts
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /usr/local/lib/hermes-ops/host.py alerts
UNIT
cat >/etc/systemd/system/hermes-ops-alerts.timer <<'UNIT'
[Unit]
Description=Check VPS conditions for Hermes Telegram alerts
[Timer]
OnCalendar=*:0/5
AccuracySec=30s
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now hermes-ops.service hermes-ops-alerts.timer
systemctl restart hermes-ops.service
for i in $(seq 1 10); do test -S /run/hermes-ops/ops.sock && break; sleep 1; done
test -S /run/hermes-ops/ops.sock
conf=/opt/hermes-vikey/config.yaml
if ! test -f "$conf.before-ops"; then cp -p "$conf" "$conf.before-ops"; fi
plugin=/opt/hermes-vikey/plugins/vps-ops
install -d -m 0755 /opt/hermes-vikey/plugins "$plugin"
install -m 0644 vps_plugin.py "$plugin/__init__.py"
install -m 0644 plugin.yaml "$plugin/plugin.yaml"
wa_plugin=/opt/hermes-vikey/plugins/whatsapp-gowa
install -d -m 0755 "$wa_plugin"
install -m 0644 wa_plugin.py "$wa_plugin/__init__.py"
install -m 0644 whatsapp.py "$wa_plugin/whatsapp.py"
install -m 0644 wa-plugin.yaml "$wa_plugin/plugin.yaml"
python3 configure.py "$conf"
if ! docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' hermes-vikey | grep -qx /run/hermes-ops; then
  image=$(docker inspect -f '{{.Config.Image}}' hermes-vikey)
  docker stop hermes-vikey >/dev/null
  docker rename hermes-vikey hermes-vikey-before-ops
  if ! docker run -d --name hermes-vikey --restart unless-stopped --memory 1g --cpus 1.5 --log-opt max-size=10m --log-opt max-file=3 -v /opt/hermes-vikey:/opt/data -v /var/lib/hermes-host-status:/run/vps-status:ro -v /run/hermes-ops:/run/hermes-ops:ro "$image" gateway run >/dev/null; then
    cp -p "$conf.before-ops" "$conf"
    docker rename hermes-vikey-before-ops hermes-vikey
    docker start hermes-vikey >/dev/null
    exit 1
  fi
else
  docker restart hermes-vikey >/dev/null
fi
sleep 4
docker exec --user 10000:10000 hermes-vikey /opt/hermes/.venv/bin/python /run/hermes-ops/client.py help
systemctl is-active hermes-ops.service hermes-ops-alerts.timer
echo OPS_DEPLOYED
