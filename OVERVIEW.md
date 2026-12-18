# Email

Email adds a cross-platform email client to Paseo with IMAP, POP3, and SMTP support, custom sender prefixes, tracker blocking, and offline anti-phishing link checks.

## What it does

- **Multi-account inbox and folders:** Manage multiple IMAP, POP3, and SMTP-only accounts with per-account folder trees (Inbox, Starred, Sent, Drafts, Trash), an optional Unified Folders view, quick filters (unread, starred, attachments, text), batch actions, and Classic (top/bottom) or Vertical (3-column) layouts with Table or Cards message lists.
- **Composing and custom sender prefixes:** Compose, reply, reply all (honoring `Reply-To`), forward, save drafts, and attach files. Supports full IMAP/POP3 + SMTP accounts, send-only SMTP accounts (`receiveProtocol: "none"`), separate incoming/outgoing login usernames, and custom sender prefixes for catch-all or multi-alias domains.
- **Reading modes and export:** Read messages in sanitized HTML (rendered inside Paseo's sandboxed `HtmlFrame`), plain text (`TXT`), or raw `EML` source. Export individual or selected messages as `PDF` or `EML`.
- **Privacy inspector and offline link protection:** Independently control tracker blocking (tracking pixels, hidden CSS beacons, and link `ping` attributes), external image blocking (keeping local `cid:` inline images), and tracking link protection (stripping tracking query parameters and warning before opening click-tracking redirects). Inspect every finding in the Email Privacy Report and review suspicious links (display-domain mismatch, userinfo `@` spoofing, raw IP hosts, Punycode/IDN homographs) offline before opening them.
- **Navigation shortcuts:** Adds a sidebar item with unread count, a Settings screen, Command Center actions (Open Email, New Email Message, Email Settings), and the `/email [to@example.com]` workspace slash command.

## How it works

The plugin runs a daemon-side mail service in Paseo's plugin subprocess that connects directly to user-configured mail servers over IMAP (including RFC 2971 ID support for NetEase and QQ servers), POP3 (RFC 1939 with TLS and STLS), and SMTP.

Message indexes, parsed bodies, raw EML source files, and attachments are cached locally on the daemon host so the inbox opens immediately across desktop, web, and mobile Paseo clients. Real-time updates stream from the daemon to connected clients over plugin subscriptions.

## Setup

- **Requirements:** Paseo `>= 0.21.3` with daemon plugins enabled, Node.js `>= 22.18.0`, and `npm` available on the daemon host to install runtime dependencies during initial Git setup.
- **Adding an account:** Open **Email** from the sidebar or Command Center and add an account. Common providers (QQ Mail, 163, 126, Gmail, Outlook, iCloud, Aliyun, Tencent Exmail, Fastmail, and Yahoo) auto-fill server settings from the email address. Expand **Configure Manually** to switch between IMAP, POP3, and SMTP-only modes, set separate incoming and SMTP usernames, or enable custom sender prefixes. Providers that require app passwords or authorization codes need one generated in the mail provider's web settings.
- **Settings:** Configure window layout, message list style, unified folders, background polling interval (manual or 1–120 minutes), new-mail notifications, default display format (`HTML`, `TXT`, or `EML`), and independent privacy toggles under **Settings → Plugins → Email** or inside the Email screen.

## Data access, permissions, and limits

- **Network access:** Connects only to the IMAP, POP3, and SMTP servers you configure. Remote images in HTML emails are blocked by default until you click **Show Images** or enable auto-loading in settings. When exporting a message to PDF, remote images are fetched only if you explicitly loaded images for that message or enabled auto-loading.
- **Local storage and credentials:** Account passwords are encrypted at rest with AES-256-GCM using a host-local key file (`.secret.key`) under `~/.paseo/plugin-data/paseo-email/` (overridable via `PASEO_EMAIL_DATA_DIR`), stored with owner-only file permissions (`0o600` files, `0o700` directories). Cached messages, attachments, and raw EML files live in the same directory on the daemon host.
- **PDF export subprocess:** When exporting to PDF, the server checks for an already-installed Chromium-based browser on the daemon host (Chrome, Chromium, Edge, Brave, or Playwright Chromium cache) and invokes it directly with `execFile` (no shell) to print the sanitized HTML document; if none is found, it falls back to the bundled `pdf-lib` renderer. The plugin never downloads or installs browsers or other software at runtime.
- **AI providers:** This plugin does not register agent hooks, does not modify agent prompts, and does not send email contents to AI providers.
- **Notifications and platform limits:** New-mail notifications are sent through Paseo's native notification system when background polling discovers unread messages. Interactive file attachment picking and direct browser downloads use web APIs on desktop and web clients; on native mobile clients, exported files and downloaded attachments are saved to the daemon host's `~/Downloads` folder, and external links open via the OS link handler.
