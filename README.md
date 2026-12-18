# Digaf Staff Lucky Draw

Standalone, production-ready staff lucky draw web application with isolated Neon PostgreSQL schema (`lucky_draw.*`), independent authentication, Verify.et Telebirr verification + HMAC webhooks, backend CSPRNG draws (`Spinning Wheel` & `Rolling Names`), regulatory compliance lock + Free Demo Mode, encrypted Firebase backups, Excel/PDF exports, and Telegram recovery/backup alerts.

## Key Isolation Guarantees
- **Separate repository & runtime**: Completely independent of Digaf Renewal Tracker.
- **Database isolation**: Uses dedicated PostgreSQL schema `lucky_draw.*` in Neon; never reads, modifies, or drops `public.*` tables.
- **Regulatory compliance lock**: Paid events and Telebirr collections stay locked until Super Admin documents & approves Ethiopian regulatory authorization. Free Demonstration Mode works out of the box.

## Vercel Deployment Checklist
1. Import `Zewdnehhaile/digaf-staff-lucky-draw` into Vercel.
2. Add the required Environment Variables (see `.env.example`):
   - `DATABASE_URL`
   - `VERIFY_ET_API_KEY`
   - `VERIFY_ET_WEBHOOK_SECRET`
   - `JWT_SECRET`
   - `BACKUP_ENCRYPTION_KEY`
   - `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_DATABASE_ID`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
   - `CRON_SECRET`
   - `TELEBIRR_ACCOUNT_HOLDER=Zewdneh`, `TELEBIRR_ACCOUNT_PHONE=0988286610`, `ENTRY_PRICE_ETB=20`
3. Configure Verify.et Webhook URL to `https://<your-vercel-domain>/api/webhooks/verify-et`.
4. Open the deployed site to claim the sole Super Admin account (`Zewdneh`).
