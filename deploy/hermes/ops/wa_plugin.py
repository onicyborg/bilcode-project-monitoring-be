import asyncio
import json
import secrets
import socket

from .whatsapp import validate

OPERATOR = 1398283663
SOCKET = "/run/hermes-ops/ops.sock"
SCHEMA = {
    "name": "prepare_whatsapp_message",
    "description": (
        "Show a Telegram confirmation button for a WhatsApp text the user explicitly asked to send. "
        "Use recipient 'self' only for the user's own number. For someone else ask for their number "
        "if unavailable. Preserve supplied message text. Report that the draft awaits confirmation "
        "after success. Only the user can send via the confirmation button."
    ),
    "parameters": {
        "type": "object",
        "properties": {"recipient": {"type": "string"}, "message": {"type": "string"}},
        "required": ["recipient", "message"],
        "additionalProperties": False,
    },
}


def send_confirmed(phone, message):
    with socket.socket(socket.AF_UNIX) as connection:
        connection.settimeout(16)
        connection.connect(SOCKET)
        request = {"action": "wa_send", "recipient": phone, "message": message}
        connection.sendall((json.dumps(request, ensure_ascii=False) + "\n").encode())
        with connection.makefile("r") as response:
            return response.read(1000).strip()


def register(ctx):
    loop = None
    bot = None
    draft = None

    async def preview(phone, body):
        from telegram import InlineKeyboardButton, InlineKeyboardMarkup

        nonlocal draft
        if draft and loop.time() < draft["expires"]:
            return {"error": "Masih ada draf aktif. Pilih Kirim atau Batal pada draf itu."}
        token = secrets.token_urlsafe(18)
        entry = {"token": token, "phone": phone, "body": body, "expires": loop.time() + 300}
        draft = entry
        try:
            card = await asyncio.wait_for(bot.send_message(
                chat_id=OPERATOR,
                text=f"Kirim WhatsApp ke +{phone}?\n\n{body}",
                parse_mode=None,
                reply_markup=InlineKeyboardMarkup([[
                    InlineKeyboardButton("Kirim", callback_data=f"hermeswa:send:{token}"),
                    InlineKeyboardButton("Batal", callback_data=f"hermeswa:cancel:{token}"),
                ]]),
            ), timeout=8)
            entry["message_id"] = card.message_id
        except Exception:
            if draft is entry:
                draft = None
            return {"error": "Draf tidak dapat ditampilkan di Telegram."}
        return {"status": "awaiting_confirmation"}

    def prepare(args, **_kwargs):
        from gateway.session_context import bound_session_env

        if (
            bound_session_env("HERMES_SESSION_PLATFORM") != "telegram"
            or bound_session_env("HERMES_SESSION_CHAT_TYPE") != "dm"
            or str(bound_session_env("HERMES_SESSION_CHAT_ID")) != str(OPERATOR)
            or str(bound_session_env("HERMES_SESSION_ACTOR_ID")) != str(OPERATOR)
        ):
            return json.dumps({"error": "Fitur ini hanya tersedia di chat pribadi operator."})
        try:
            phone, body = validate(args.get("recipient"), args.get("message"))
        except ValueError as exc:
            return json.dumps({"error": str(exc)})
        if loop is None or not loop.is_running() or bot is None:
            return json.dumps({"error": "Gateway Telegram belum siap."})
        future = asyncio.run_coroutine_threadsafe(preview(phone, body), loop)
        try:
            return json.dumps(future.result(timeout=12))
        except Exception:
            future.cancel()
            return json.dumps({"error": "Draf tidak dapat ditampilkan di Telegram."})

    async def on_button(update, _context):
        nonlocal draft
        query = update.callback_query
        chat = update.effective_chat
        if not chat or chat.type != "private" or chat.id != OPERATOR or query.from_user.id != OPERATOR:
            await query.answer()
            return
        _, decision, token = query.data.split(":")
        entry = draft
        if not entry or token != entry["token"] or getattr(query.message, "message_id", None) != entry.get("message_id"):
            await query.answer("Draf ini sudah tidak aktif.")
            return
        draft = None
        if loop.time() >= entry["expires"]:
            await query.answer("Draf sudah kedaluwarsa.")
            return
        await query.answer()
        if decision == "cancel":
            result = "Pengiriman dibatalkan."
        else:
            try:
                result = await asyncio.to_thread(send_confirmed, entry["phone"], entry["body"])
            except OSError:
                result = ""
            if not result:
                result = "Status pengiriman belum bisa dipastikan. Cek WhatsApp sebelum mencoba lagi."
        await query.edit_message_text(
            f"{result}\n\nTujuan +{entry['phone']}\n\n{entry['body']}", parse_mode=None,
        )

    def wire(application, _adapter):
        from telegram.ext import CallbackQueryHandler

        nonlocal loop, bot
        loop, bot = asyncio.get_running_loop(), application.bot
        application.add_handler(CallbackQueryHandler(on_button, pattern=r"^hermeswa:(send|cancel):[\w-]+$"))

    ctx.register_platform_handler("telegram", wire)
    ctx.register_tool(
        name=SCHEMA["name"], toolset="whatsapp_gowa", schema=SCHEMA,
        handler=prepare, default_platforms=("telegram",),
    )
