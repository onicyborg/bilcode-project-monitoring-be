from pathlib import Path
import os
import sys
import yaml

path = Path(sys.argv[1])
owner = path.stat()
config = yaml.safe_load(path.read_text()) or {}
actions = ("cleanup", "backup", "restart_bilcode", "restart_catat", "restart_gowa", "restart_bid")
commands = (
    "help", "status", "health", "deploy", "disk", "network", "backups", "github",
    "logs_bilcode", "logs_catat", "logs_gowa", "logs_bid", "logs_telegram",
    "alert_status", "alert_on", "alert_off", *actions,
    *("confirm_" + action for action in actions),
)
quick = config.setdefault("quick_commands", {})
for name in commands:
    quick["vps_" + name] = {
        "type": "exec",
        "command": "/opt/hermes/.venv/bin/python /run/hermes-ops/client.py " + name,
    }
# Telegram chat may interpret requests, but only the quick command dispatcher can
# call the broker. Keep toolsets that can read files or execute commands out.
config.setdefault("platform_toolsets", {})["telegram"] = ["clarify"]
agent = config.setdefault("agent", {})
blocked = agent.setdefault("disabled_toolsets", [])
for item in (
    "terminal", "file", "code_execution", "delegation", "browser", "computer_use",
    "cronjob", "skills", "memory", "messaging", "session_search",
):
    if item not in blocked:
        blocked.append(item)
config["unauthorized_dm_behavior"] = "ignore"
temp = path.with_suffix(".ops-new")
fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as handle:
    handle.write(yaml.safe_dump(config, sort_keys=False))
    os.fchown(handle.fileno(), owner.st_uid, owner.st_gid)
temp.replace(path)
print(f"OPS_CONFIGURED={len(commands)}")
