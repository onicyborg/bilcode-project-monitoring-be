from pathlib import Path
import os
import sys
import yaml
from vps_plugin import COMMANDS

path = Path(sys.argv[1])
owner = path.stat()
config = yaml.safe_load(path.read_text()) or {}
quick = config.get("quick_commands", {})
for name in COMMANDS:
    quick.pop("vps_" + name, None)
plugins = config.setdefault("plugins", {})
enabled = plugins.setdefault("enabled", [])
if "vps-ops" not in enabled:
    enabled.append("vps-ops")
# The plugin registers slash commands only, separate from the model's tools.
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
print(f"OPS_CONFIGURED={len(COMMANDS)}")
