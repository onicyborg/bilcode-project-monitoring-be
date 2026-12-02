# Bilcode chat API discovery

Inspected on 2 December 2026. Scope: endpoint and payload research only, with no real messages, uploads, read receipts, typing signals, edits, reactions, archive/mute changes or WebSocket connections sent.

## Evidence and limits

Public dashboard assets inspected:

- `https://dashboard.bilcode.id/assets/index-BOic1hWS.js`: authenticated Axios client, refresh handling and Reverb configuration.
- `https://dashboard.bilcode.id/assets/input-0BFSRK1p.js`: messaging API service and React Query/realtime hooks.
- `https://dashboard.bilcode.id/assets/MessagingShell-o-7jvZhQ.js`: thread/message UI, composer, attachment workflow and client-side file checks.
- `https://dashboard.bilcode.id/assets/presignedUpload-CfzN8u-Z.js`: direct storage PUT helper.

The messaging service object was evaluated in an isolated local VM with a fake Axios adapter that records method/path/body. No HTTP transport was supplied. Dummy thread/message IDs 123/456 were used only in this offline adapter. This establishes serialized payloads from the deployed frontend code; it does not establish backend acceptance or permissions.

One live read-only request was made: `GET https://api.bilcode.id/api/messages/threads` with the supplied refresh cookie, without Bearer authorization. Result: HTTP 401 `Unauthenticated.` No auth refresh, login or mutation endpoint was invoked. Consequently authenticated response schemas, account permissions and current thread IDs remain unverified. No raw cookies, tokens, client messages or attachment contents are stored here.

## Authentication

The frontend Axios base is `https://api.bilcode.id/api`, with `withCredentials: true` and `Authorization: Bearer <access_token>` from its auth state. On 401 the app uses `POST /api/auth/refresh`, then retries with the returned `access_token`. Refreshes are deduplicated within that browser app. Refresh cookie alone was insufficient for the tested messages GET.

Do not create a second login/refresh owner for chat. The monitoring backend should proxy chat using its existing Bilcode access token and refresh machinery. The browser should receive only monitoring panel JWTs, never Bilcode cookies/access tokens. Shared refresh serialization is necessary to avoid token-rotation races between project checks, bid monitoring and chat.

## Core routes

All paths below are relative to `https://api.bilcode.id/api`.

| Method | Path | Request / frontend expectation |
| --- | --- | --- |
| GET | `/messages/threads` | Frontend reads `{threads:[...]}` |
| GET | `/messages/threads/{threadId}/messages?page=2` | Optional page; frontend reads `{messages:{data:[...],current_page:...}}` |
| POST | `/messages/threads/{threadId}/messages` | JSON `{body?,attachments?,reply_to_id?}`; frontend reads `{message:...}` |
| POST | `/messages/threads/{threadId}/read` | No body in service; read receipt mutation |
| GET | `/messages/threads/{threadId}/search?q=...` | Search query |
| GET | `/messages/threads/{threadId}/media` | Thread media |
| POST | `/messages/threads/{threadId}/mute` | Toggle |
| POST | `/messages/threads/{threadId}/archive` | Toggle |
| PUT | `/messages/{messageId}` | `{body:"edited text"}` |
| DELETE | `/messages/{messageId}` | No body |
| POST | `/messages/{messageId}/reactions` | `{emoji:"..."}` |
| POST | `/messages/{messageId}/pin` | Toggle |
| POST | `/messages/group-threads` | Group configuration object; schema not yet mapped |
| PATCH | `/messages/group-threads/{threadId}` | Group configuration object; schema not yet mapped |

A project ID is not a thread ID. Select the real `thread.id` returned in the authorized thread list; project-linked threads can be matched using `thread.project.id`.

### Send text

```json
{"body":"message text"}
```

### Send reply / attachments

```json
{
  "body":"message text",
  "attachments":[{"path":"storage key returned by upload completion","name":"example.png"}],
  "reply_to_id":456
}
```

`reply_to_id` is the existing message ID. Local composer fields `files` and `replyTo` are used for optimistic UI only; the actual service serializes only `body`, `attachments`, and `reply_to_id`. Undefined fields are omitted by JSON serialization. Attachment-only messages omit body in the frontend. Server validation (text length, attachment-only acceptance, permissions) has not been exercised.

## Upload workflow

1. `POST /messages/attachments/presign` with `{filename,mime_type,size,thread_id}`.
2. If response indicates `direct` and provides `upload_url`, PUT the file bytes directly to that URL, Content-Type from the file. The direct helper does not attach the Bilcode Bearer token.
3. `POST /messages/attachments/complete` with `{key,filename,thread_id,size,mime_type}`.
4. Send `{path: response.path || presign.key, name: response.name || filename}` in the message attachments array.

Fallback: multipart POST to `/messages/attachments/image`, `/messages/attachments/video` or `/messages/attachments/file`; form fields `file` and `thread_id`. Composer checks image sizes up to 5 MiB, video up to 100 MiB, other files up to 10 MiB. These are observed client-side checks, not verified server limits. No presign/upload/complete endpoints were called in this research.

There is also a generic `/upload/presign` + `/upload/complete` helper elsewhere in the app. Chat uses the message-specific endpoints above, so generic uploads should not be substituted without verification.

## Response fields observed in frontend consumers

Thread consumers use `id`, `project` (or null for general chats), `client`, `worker`, `is_group`, `title`, `unread`, `archived`, `last_message_at`, and `last_message_preview`. Message consumers use `id`, `thread_id`, `sender_id`, `sender`, `body`, `attachments`, `reply_to`, `created_at`, `edited_at`, `deleted_at`, `pinned_at`, and `reactions`.

These are code-derived expectations, not a live response capture. The messages API is page-based; the UI has a load-older action and merges/deduplicates by message ID. Do not assume every displayed field is required or non-null.

## Polling and realtime

- Thread and selected-message queries refetch every 15 seconds, in foreground only. Thread list also refreshes on focus.
- Realtime uses Laravel Echo/Reverb with `ws.bilcode.id:443`, TLS.
- Private subscription is `thread.{threadId}`; events `.MessageSent` and `.MessageUpdated`.
- Authorization posts `socket_id` and `channel_name` to `https://api.bilcode.id/broadcasting/auth` (outside `/api`).
- The frontend sends `typing` whispers with `{userId,name}` at most once every two seconds and clears the peer typing indicator after three seconds.
- Receiving a message while a thread is open schedules `/read` after about 800 ms. Opening/using live UI may therefore change read state without clicking Send.

No WebSocket session or private-channel authorization was initiated. Polling-only MVP avoids this extra connection/auth surface initially.

## Proposed monitoring integration

1. Read thread list/history through the backend's existing shared Bilcode session, validate schemas and show unread state without auto-marking read on background polling.
2. Add explicit compose/reply, preview and user-triggered Send. No AI auto-replies. Validate thread membership/permissions upstream rather than guessing IDs. Record message IDs and handle timeouts as uncertain delivery; never blindly resend a POST when its response is lost.
3. Keep optional mutations such as read receipts explicit in the first implementation. Typing indicators, reactions, edits and archive can be added later.
4. Add attachment upload only after authenticating and verifying real responses, preserving the thread-specific upload flow and avoiding Bearer leakage to storage URLs.
5. Introduce realtime only if needed. Polling should pause or back off on auth failures and reuse the same refresh lock as monitoring.

Before implementation is considered complete: verify authenticated GET response shapes, pagination semantics, current thread permissions, and errors using the single service-owned session. A real message-send acceptance test requires separate explicit permission; this task authorizes discovery/interception only.

## Implemented in the monitoring panel

The protected panel at `/chat` lists conversations, paginates message history, and sends text on the operator's explicit Send action. Incoming attachments have a separate download control. Supported images open in a preview dialog and videos have inline playback. The selected room subscribes to private Reverb message and typing events, with foreground polling every 15 seconds. Read receipts are triggered explicitly from room tools. Background checks only read chat. The backend uses the existing session and never independently rotates credentials during a scheduled scan.

Each monitoring cycle checks for new client messages and sends a preview and thread link to the configured operator WhatsApp number. The ChatCursor migration establishes the earliest notification time; previously received chat remains available in history. Per-thread checkpoints advance after gateway acknowledgement and survive backend restarts. A lost acknowledgement can result in a repeated WhatsApp alert. Failures appear as CHAT_SYNC_FAILED in the notification log. No new environment keys are required.

Uploads use Bilcode’s signed storage PUT when available. The fallback forwards multipart data through the service session. Larger fallback transfers stage 192 KiB chunks on the backend to stay within the existing reverse proxy limit. Short-lived encrypted tickets bind completed attachments to their room. Submitting an attachment-only message is supported.

Chat payloads, pagination, attachment transfers, GOWA failure recovery, and restart behavior were exercised against local substitutes. Production delivery to a client was deliberately not tested.
