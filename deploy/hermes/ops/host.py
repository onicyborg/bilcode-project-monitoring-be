#!/usr/bin/env python3
"""Host-side, allowlisted operations for the private Telegram gateway."""
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import socket
import socketserver
import ssl
import stat
import struct
import subprocess
import sys
import tarfile
import time
import urllib.request
from urllib.parse import urlsplit
import whatsapp

SOCKET = Path("/run/hermes-ops/ops.sock")
STATE = Path("/var/lib/hermes-ops")
ATTACHMENTS = Path("/opt/bilcode-bid-inputs")
HERMES_UID = 10000
SERVICES = {
    "bilcode": "bilcode-monitoring-backend-api-1",
    "catat": "catat-denda-backend-api-1",
    "gowa": "wa-notification-gowa-1",
    "bid": "bilcode-hermes-bid",
    "telegram": "hermes-vikey",
}
ENDPOINTS = {
    "Bilcode API": "https://api-bilcode-monitoring.geats.web.id/api/health",
    "Panel Bilcode": "https://bilcode-monitoring.geats.web.id/",
}
CONFIG_PATHS = (
    Path("/opt/bilcode-monitoring-api/docker-compose.yml"),
    Path("/opt/bilcode-monitoring-api/.deployment.env"),
)
SAFE_DIR = re.compile(r"project-[1-9][0-9]*-[A-Za-z0-9]{6}$")
ACTIONS = {"cleanup", "backup", "restart_bilcode", "restart_catat", "restart_gowa", "restart_bid"}
MAX_OUTPUT = 3300


def run(*args, timeout=8):
    result = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=True)
    return result.stdout


def redact(text):
    text = re.sub(r"(?i)(?:Bearer|Basic)\s+[\w./+=:-]{8,}", "[disamarkan]", text)
    text = re.sub(r"\b(?:vk-[a-f0-9-]{36}|npg_\w+|gh[opusr]_\w+|\d{8,}:[\w-]{20,})\b", "[disamarkan]", text)
    text = re.sub(r"(?i)(cookie|token|secret|password|api[_-]?key|authorization)\s*[\x22']?\s*[:=].*", r"\1=[disamarkan]", text)
    return text


def inspect(service):
    name = SERVICES[service]
    fmt = "{{json .State}}\t{{json .Config.Image}}\t{{json .Created}}\t{{json .RestartCount}}"
    status, image, created, restarts = run("docker", "inspect", "--format", fmt, name).strip().split("\t")
    return json.loads(status), json.loads(image), json.loads(created), json.loads(restarts)


def health():
    rows = []
    for service, container in SERVICES.items():
        try:
            state, _, _, restarts = inspect(service)
            health_status = state.get("Health", {}).get("Status", "tanpa health check")
            rows.append(f"{container}: {state['Status']}, {health_status}, restart {restarts}")
        except (OSError, subprocess.SubprocessError, ValueError):
            rows.append(f"{container}: status tidak tersedia")
    return "\n".join(rows)


def status():
    return "\n".join([
        "Status VPS · " + datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        run("uptime").strip(), run("free", "-m").strip(), run("df", "-hP", "/").strip(),
        run("df", "-iP", "/").strip(), health(),
    ])


def deployment():
    rows = []
    for service in SERVICES:
        try:
            state, image, created, _ = inspect(service)
            try:
                revision = run("docker", "image", "inspect", "--format",
                               '{{index .Config.Labels "org.opencontainers.image.revision"}}', image).strip()
            except subprocess.SubprocessError:
                revision = ""
            rows.append(f"{service}: container dibuat {created}\n  Mulai {state['StartedAt']}\n  Image {image}\n  Commit {revision or 'belum tercatat'}")
        except (OSError, subprocess.SubprocessError, ValueError):
            rows.append(f"{service}: metadata belum tersedia")
    record = Path("/opt/bilcode-monitoring-api/last-successful-deployment.json")
    if record.is_file():
        rows.insert(0, "Deploy Bilcode tercatat: " + record.read_text()[:700])
    else:
        rows.insert(0, "Riwayat deploy CI Bilcode: https://github.com/onicyborg/bilcode-project-monitoring-be/actions")
    return "\n".join(rows)


def https_health():
    messages = []
    for name, url in ENDPOINTS.items():
        try:
            with urllib.request.urlopen(url, timeout=4, context=ssl.create_default_context()) as response:
                messages.append(f"{name}: HTTP {response.status}, TLS valid")
            hostname = urlsplit(url).hostname
            with socket.create_connection((hostname, 443), timeout=4) as connection:
                with ssl.create_default_context().wrap_socket(connection, server_hostname=hostname) as tls:
                    expiry = tls.getpeercert()["notAfter"]
            days = int((ssl.cert_time_to_seconds(expiry) - time.time()) / 86400)
            messages.append(f"  Sertifikat kedaluwarsa dalam {days} hari")
        except (OSError, ValueError) as exc:
            messages.append(f"{name}: {type(exc).__name__}")
    return "\n".join(messages)


def preview_cleanup():
    cutoff = time.time() - 86400
    entries = []
    if not ATTACHMENTS.is_dir():
        return entries
    for path in ATTACHMENTS.iterdir():
        if not SAFE_DIR.fullmatch(path.name):
            continue
        try:
            info = path.lstat()
            if not stat.S_ISDIR(info.st_mode) or info.st_mtime >= cutoff:
                continue
            total = 0
            for child in path.iterdir():
                item = child.lstat()
                if not stat.S_ISREG(item.st_mode) or item.st_mtime >= cutoff:
                    break
                total += item.st_size
            else:
                entries.append({"name": path.name, "inode": info.st_ino, "mtime": info.st_mtime_ns, "bytes": total})
        except FileNotFoundError:
            continue
    return sorted(entries, key=lambda row: row["name"])[:50]


def backup():
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    output = STATE / f"compose-{stamp}.tar.gz"
    paths = [p for p in CONFIG_PATHS if p.is_file() and not p.is_symlink()]
    if not paths:
        return "File Compose Bilcode belum ditemukan."
    with tarfile.open(output, "x:gz") as archive:
        for path in paths:
            archive.add(path, arcname=path.name, recursive=False)
    with tarfile.open(output, "r:gz") as archive:
        names = archive.getnames()
    return f"Backup konfigurasi {output.name} terverifikasi: {', '.join(names)}."


def atomic_json(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data), encoding="utf-8")
    temp.replace(path)


def confirm(action):
    path = STATE / (action + ".json")
    if not path.is_file():
        return "Jalankan perintah preview terlebih dahulu."
    data = json.loads(path.read_text())
    path.unlink()
    if time.time() > data["expires"]:
        return "Preview kedaluwarsa. Jalankan preview lagi."
    if action == "cleanup":
        current = {row["name"]: row for row in preview_cleanup()}
        removed = 0
        for row in data["entries"]:
            if row == current.get(row["name"]):
                shutil.rmtree(ATTACHMENTS / row["name"])
                removed += 1
        return f"{removed} folder lama dihapus dari {len(data['entries'])} kandidat preview."
    if action == "backup":
        return backup()
    service = action.removeprefix("restart_")
    state, image, _, _ = inspect(service)
    if data["image"] != image or data["started"] != state["StartedAt"]:
        return "Deployment berubah setelah preview. Tinjau lagi sebelum restart."
    run("docker", "restart", "-t", "8", SERVICES[service], timeout=16)
    state, _, _, _ = inspect(service)
    health_status = state.get("Health", {}).get("Status", "tanpa health check")
    return f"{service} selesai direstart. Status {state['Status']}, {health_status}. Cek /vps_health untuk hasil berikutnya."


def preview(action):
    data = {"expires": time.time() + 300}
    if action == "cleanup":
        data["entries"] = preview_cleanup()
        if not data["entries"]:
            return "Tidak ada folder pekerjaan lama yang memenuhi syarat."
        entries = data["entries"]
        size = sum(row["bytes"] for row in entries)
        description = f"{len(entries)} folder >24 jam, {size / (1024 * 1024):.1f} MiB\n" + "\n".join(row["name"] for row in entries[:10])
    elif action == "backup":
        description = "Buat arsip lokal untuk Compose dan referensi image Bilcode, lalu verifikasi arsip."
    else:
        service = action.removeprefix("restart_")
        state, image, _, _ = inspect(service)
        data.update(image=image, started=state["StartedAt"])
        description = f"Restart {SERVICES[service]} ({state['Status']}). Permintaan aktif dapat terputus."
    atomic_json(STATE / (action + ".json"), data)
    return description + f"\nUntuk menyetujui dalam 5 menit, ketik /vps_confirm_{action}."


def dispatch(command):
    if command == "status":
        return status()
    if command == "health":
        return health()
    if command == "deploy":
        return deployment()
    if command == "disk":
        storage = run("docker", "system", "df", timeout=12)
        return run("df", "-hP", "/") + storage + f"\nKandidat folder lampiran lama: {len(preview_cleanup())}. Gunakan /vps_cleanup untuk preview."
    if command == "network":
        return https_health()
    if command.startswith("logs_") and command[5:] in SERVICES:
        # Application log lines may contain data or credentials. Give counts rather than forwarding bodies.
        proc = subprocess.run(
            ["docker", "logs", "--since", "1h", "--tail", "250", SERVICES[command[5:]]],
            capture_output=True, text=True, timeout=8, check=True,
        )
        lines = (proc.stdout + proc.stderr).splitlines()
        findings = [label + ": " + str(sum(bool(re.search(pattern, line, re.I)) for line in lines)) for label, pattern in (
            ("Error", r"\berror\b|\bfatal\b"), ("Timeout", r"timed?\s*out|timeout"),
            ("Koneksi", r"ECONN|network error|connection refused"), ("Warning", r"\bwarn(?:ing)?\b"),
        )]
        return f"{SERVICES[command[5:]]} · 1 jam terakhir, hingga 250 baris\n" + "\n".join(findings)
    if command == "backups":
        files = sorted(STATE.glob("compose-*.tar.gz"), reverse=True)[:5]
        return "\n".join(f"{x.name} · {x.stat().st_size} byte" for x in files) or "Belum ada backup konfigurasi."
    if command == "github":
        return ("Deploy & rollback Bilcode lewat workflow repo.\n"
                "Backend: https://github.com/onicyborg/bilcode-project-monitoring-be/actions\n"
                "Frontend: https://github.com/onicyborg/bilcode-project-monitoring-fe/actions\n"
                "Gunakan /vps_deploy untuk membandingkan commit/image sebelum membuat perubahan.")
    if command == "help":
        return ("Baca: /vps_status /vps_health /vps_deploy /vps_disk /vps_network /vps_backups\n"
                "Log: /vps_logs_bilcode /vps_logs_catat /vps_logs_gowa /vps_logs_bid /vps_logs_telegram\n"
                "Preview: /vps_cleanup /vps_backup /vps_restart_bilcode /vps_restart_catat /vps_restart_gowa /vps_restart_bid\n"
                "Deployment & rollback: /vps_github\n"
                "Peringatan: /vps_alert_status /vps_alert_on /vps_alert_off")
    if command == "alert_status":
        return "Peringatan disk dan kesehatan Docker " + ("aktif." if (STATE / "alerts.enabled").exists() else "nonaktif. Ketik /vps_alert_on untuk mengaktifkan.")
    if command in {"alert_on", "alert_off"}:
        gate = STATE / "alerts.enabled"
        if command == "alert_on":
            gate.touch()
            return "Peringatan aktif. Kondisi perlu muncul dua kali sebelum Telegram dikirim."
        gate.unlink(missing_ok=True)
        return "Peringatan dinonaktifkan."
    if command in ACTIONS:
        return preview(command)
    action = command.removeprefix("confirm_")
    if command.startswith("confirm_") and action in ACTIONS:
        return confirm(action)
    return "Perintah tidak tersedia. Ketik /vps_help."


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(4)
        _, uid, _ = struct.unpack("3i", self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != HERMES_UID:
            return
        line = self.rfile.readline(8192)
        if line.startswith(b"{"):
            self.handle_whatsapp(line)
            return
        command = line.decode("ascii", errors="replace").strip()
        if not re.fullmatch(r"[a-z_]{1,40}", command):
            return
        try:
            with (STATE / "operation.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                result = dispatch(command)
            print(f"telegram_operator=1398283663 command={command} result=finished", flush=True)
        except Exception as exc:
            print(f"telegram_operator=1398283663 command={command} result={type(exc).__name__}", flush=True)
            result = f"Operasi gagal ({type(exc).__name__})."
        self.wfile.write((redact(result)[:MAX_OUTPUT] + "\n").encode())

    def handle_whatsapp(self, line):
        action = "unknown"
        try:
            payload = json.loads(line)
            action = payload.get("action")
            if action not in ("wa_status", "wa_send"):
                return
            config = json.loads(run(
                "docker", "inspect", "--format", "{{json .Config.Env}}", SERVICES["gowa"],
            ))
            credential = next(
                item.partition("=")[2].split(",", 1)[0]
                for item in config if item.startswith("APP_BASIC_AUTH=")
            )
            if ":" not in credential:
                raise ValueError("Invalid GOWA credential configuration")
            if action == "wa_status":
                result = "Perangkat GOWA terhubung." if whatsapp.connected(credential) else "Perangkat GOWA belum terhubung."
            else:
                phone, body = whatsapp.validate(payload["recipient"], payload["message"])
                result = whatsapp.send(credential, phone, body)
            print(f"telegram_operator=1398283663 command={action} result=finished", flush=True)
        except Exception:
            print("telegram_operator=1398283663 whatsapp_operation_failed", flush=True)
            result = "Status WhatsApp belum bisa dipastikan. Cek WhatsApp sebelum mencoba lagi."
        self.wfile.write((result + "\n").encode())


def alerts():
    if not (STATE / "alerts.enabled").exists():
        return
    now = {}
    usage = shutil.disk_usage("/")
    if usage.used / usage.total >= 0.85:
        now["disk"] = "Penggunaan disk VPS mencapai 85% atau lebih."
    unknown = set()
    for service in ("bilcode", "catat", "gowa", "bid"):
        try:
            state, _, _, _ = inspect(service)
            if state.get("Status") != "running" or state.get("Health", {}).get("Status") == "unhealthy":
                now[service] = f"Service {service} tidak sehat."
        except (OSError, subprocess.SubprocessError, ValueError):
            unknown.add(service)
    tracking = STATE / "alerts.json"
    old = json.loads(tracking.read_text()) if tracking.exists() else {}
    counts = {key: min(2, old.get("counts", {}).get(key, 0) + 1) for key in now}
    sent = set(old.get("sent", []))
    active = {key for key, count in counts.items() if count >= 2}
    added = active - sent
    recovered = sent - now.keys() - unknown
    if added or recovered:
        env = Path("/opt/hermes-vikey/.env").read_text()
        token = next((line.split("=", 1)[1].strip() for line in env.splitlines() if line.startswith("TELEGRAM_BOT_TOKEN=")), "")
        if not re.fullmatch(r"\d+:[A-Za-z0-9_-]+", token):
            raise RuntimeError("Telegram credential unavailable")
        text = "\n".join(["Status VPS", *(now[k] for k in sorted(added)), *(f"Pulih: {k}." for k in sorted(recovered))])
        request = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json.dumps({"chat_id": 1398283663, "text": text}).encode(),
            {"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=8) as response:
                if not json.load(response).get("ok"):
                    raise OSError()
        except Exception:
            raise RuntimeError("Telegram alert delivery failed") from None
        sent = (sent | added) - recovered
    atomic_json(tracking, {"counts": counts, "sent": sorted(sent)})


def main():
    os.umask(0o077)
    if len(sys.argv) > 1 and sys.argv[1] == "alerts":
        alerts()
        return
    SOCKET.unlink(missing_ok=True)
    with socketserver.ThreadingUnixStreamServer(str(SOCKET), Handler) as server:
        os.chown(SOCKET, HERMES_UID, HERMES_UID)
        os.chmod(SOCKET, 0o600)
        server.serve_forever()


if __name__ == "__main__":
    main()
