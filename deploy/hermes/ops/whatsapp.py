"""GOWA transport on the VPS host."""
import base64
import http.client
import json
import re
import unicodedata

PERSONAL = "6281347890520"
DEVICE = "personal"


def validate(recipient, message):
    if not isinstance(recipient, str) or not isinstance(message, str):
        raise ValueError("Nomor tujuan dan isi pesan diperlukan.")
    phone = PERSONAL if recipient == "self" else re.sub(r"[ +().-]", "", recipient)
    if phone.startswith("08"):
        phone = "62" + phone[1:]
    if not re.fullmatch(r"[1-9][0-9]{7,14}", phone):
        raise ValueError("Gunakan nomor WhatsApp lengkap dengan kode negara.")
    if not message.strip() or len(message) > 1000 or any(
        unicodedata.category(c) in {"Cc", "Cf", "Cs"} and c not in "\n\t" for c in message
    ):
        raise ValueError("Isi pesan perlu 1–1000 karakter teks.")
    return phone, message


def call_gowa(credential, method, path, body=None):
    connection = http.client.HTTPConnection("127.0.0.1", 3000, timeout=10)
    try:
        connection.request(method, path, body, {
            "Authorization": "Basic " + base64.b64encode(credential.encode()).decode(),
            "Content-Type": "application/json",
            "X-Device-Id": DEVICE,
        })
        response = connection.getresponse()
        status = response.status
        return status, json.loads(response.read(64 * 1024))
    finally:
        connection.close()


def connected(credential):
    status, data = call_gowa(credential, "GET", f"/devices/{DEVICE}/status")
    result = data.get("results", {})
    return status == 200 and result.get("is_connected") is True and result.get("is_logged_in") is True


def send(credential, phone, message):
    status, data = call_gowa(credential, "POST", "/send/message", json.dumps({
        "phone": phone,
        "message": message,
    }))
    if 200 <= status < 300 and data.get("code") == "SUCCESS":
        return "GOWA menerima pesan untuk dikirim."
    return "GOWA belum mengonfirmasi pengiriman. Cek WhatsApp sebelum mencoba lagi."
