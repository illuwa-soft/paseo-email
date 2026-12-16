# Email

Email adds a Thunderbird-inspired email client to Paseo with support for IMAP, POP3, and SMTP mail servers, featuring a unified toolbar, collapsible folder tree, quick filter bar, Classic/Vertical layouts, and Table/Cards message views.

## How it works

The plugin runs a daemon-side mail service that connects directly to configured mail servers over IMAP or POP3 to receive mail and over SMTP to send mail. Message headers, bodies, and attachments are cached locally on the daemon host so the inbox opens immediately and works smoothly across desktop, web, and mobile Paseo clients.

## Setup

Open **Email** from the Paseo sidebar or Command Center and add an email account. Common providers (QQ Mail, 163, 126, Gmail, Outlook, iCloud, Aliyun, Tencent Exmail, Fastmail, and Yahoo) are auto-detected from your email address. For custom servers or POP3 mode, expand **Advanced** to adjust host, port, and TLS/STARTTLS encryption.

Requires Paseo 0.21.3 or later.

## Capabilities and data

- Receives mail via IMAP (with RFC 2971 ID support for NetEase/QQ servers) and POP3 (RFC 1939 with TLS and STLS).
- Sends mail via SMTP with CC, BCC, reply threading headers, drafts, and file attachments.
- Renders HTML emails inside Paseo's sandboxed `HtmlFrame` with external images blocked by default until loaded.
- Stores encrypted account credentials and cached mail under `~/.paseo/plugin-data/paseo-email/` with owner-only file permissions.
- Sends optional new-mail notifications through Paseo when background sync finds unread messages.
