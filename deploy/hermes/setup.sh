#!/usr/bin/env bash
set -euo pipefail
umask 077
work=/opt/hermes-bid
install -d -m 0700 "$work"
install -d -m 0750 -o 1000 -g 10000 /opt/bilcode-hermes-auth
install -d -m 2750 -o 1000 -g 10000 /opt/bilcode-bid-inputs
if [ ! -s /opt/bilcode-hermes-auth/api-key ]; then
 openssl rand -hex 32 >/opt/bilcode-hermes-auth/api-key
fi
chown 1000:10000 /opt/bilcode-hermes-auth/api-key
chmod 0640 /opt/bilcode-hermes-auth/api-key
{
 grep '^VIKEY_API_KEY=' /opt/hermes-vikey/.env
 printf 'API_SERVER_KEY='
 cat /opt/bilcode-hermes-auth/api-key
 printf 'API_SERVER_ENABLED=true\nAPI_SERVER_HOST=0.0.0.0\nAPI_SERVER_PORT=8642\n'
} > "$work/.env.new"
mv "$work/.env.new" "$work/.env"
cat > "$work/config.yaml" <<'YAML'
model:
  default: openai/gpt-5.6-luna
  provider: vikey
  base_url: https://api.vikey.ai/v1
  key_env: VIKEY_API_KEY
  api_mode: chat_completions
providers:
  vikey:
    name: Vikey
    base_url: https://api.vikey.ai/v1
    key_env: VIKEY_API_KEY
    model: openai/gpt-5.6-luna
    models:
      openai/gpt-5.6-luna: {}
platform_toolsets:
  api_server:
    - file
    - skills
skills:
  auto_load:
    - generate-bid
agent:
  max_turns: 12
  disabled_toolsets:
    - terminal
    - web
    - browser
    - memory
    - cronjob
    - messaging
gateway:
  api_server:
    max_concurrent_runs: 1
YAML
install -d -m 0750 "$work/skills/generate-bid"
install -m 0640 "${1:-$(dirname "$0")/generate-bid/SKILL.md}" "$work/skills/generate-bid/SKILL.md"
chown -R 10000:10000 "$work"
if ! docker container inspect bilcode-hermes-bid >/dev/null 2>&1; then
 image=$(docker inspect -f '{{.Config.Image}}' hermes-vikey)
 docker run -d --name bilcode-hermes-bid --restart unless-stopped --memory 1g --cpus 1.5 --log-opt max-size=10m --log-opt max-file=3 --network bilcode-monitoring-services -v "$work:/opt/data" -v /opt/bilcode-bid-inputs:/bid-inputs:ro "$image" gateway run >/dev/null
else
 docker restart bilcode-hermes-bid >/dev/null
fi
cat >/etc/tmpfiles.d/bilcode-bid-inputs.conf <<'CONF'
d /opt/bilcode-bid-inputs 2750 1000 10000 1d
CONF
echo HERMES_BID_DEPLOYED
