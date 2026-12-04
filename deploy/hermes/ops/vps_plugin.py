import asyncio
from functools import partial
import sys

OPERATOR = "1398283663"
ACTIONS = ("cleanup", "backup", "restart_bilcode", "restart_catat", "restart_gowa", "restart_bid")
COMMANDS = (
    "help", "status", "health", "deploy", "disk", "network", "backups", "github",
    "logs_bilcode", "logs_catat", "logs_gowa", "logs_bid", "logs_telegram",
    "alert_status", "alert_on", "alert_off", *ACTIONS,
    *("confirm_" + action for action in ACTIONS),
)


async def handle(command, raw_args, *, source=None):
    if (
        source is None
        or getattr(source.platform, "value", source.platform) != "telegram"
        or source.chat_type != "dm"
        or str(source.user_id) != OPERATOR
        or str(source.chat_id) != OPERATOR
        or source.is_bot
    ):
        return "Perintah VPS hanya tersedia di chat pribadi operator."
    if raw_args.strip():
        return f"Gunakan /vps_{command} tanpa argumen."
    try:
        process = await asyncio.create_subprocess_exec(
            sys.executable, "/run/hermes-ops/client.py", command,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        output, _ = await process.communicate()
    except OSError:
        return "Layanan operasi VPS tidak dapat dijangkau."
    if process.returncode or not output.strip():
        return "Layanan operasi VPS tidak dapat dijangkau."
    return output.decode(errors="replace").strip()


def register(ctx):
    for command in COMMANDS:
        ctx.register_command(
            "vps_" + command,
            handler=partial(handle, command),
            description="Operasi VPS · " + command.replace("_", " "),
            busy_policy="dispatch",
        )
