# অচেনা আড্ডা (Ochena Adda)

নাম-পরিচয় ছাড়া অচেনা মানুষের সঙ্গে লাইভ আড্ডার ওয়েবসাইট।
Anonymous stranger chat — no account, random alias, topic/mood matchmaking.

**Stack:** Node.js + Express + Socket.io · in-memory (no database) · Bengali mobile-first UI

## Features
- অ্যাকাউন্ট ছাড়াই এক ট্যাপে আড্ডা শুরু, এলোমেলো ছদ্মনাম
- বিষয় (আড্ডা/মনের কথা/গান/পড়াশোনা/ক্যারিয়ার/গল্প) ও মুড অনুযায়ী ম্যাচিং
- টাইপিং ইন্ডিকেটর, নতুন সঙ্গী (স্কিপ), রিপোর্ট বোতাম
- নিরাপত্তা: মোবাইল নম্বর / ইমেইল / লিংক / সোশ্যাল আইডি পাঠানো সার্ভার থেকে ব্লক
- গালির ফিল্টার (বাংলা + ইংরেজি), স্প্যাম রেট-লিমিট (২০ মেসেজ / ১০ সেকেন্ড)
- ৩ বার রিপোর্ট পেলে ১ ঘণ্টা IP ব্যান
- লাইভ অনলাইন সংখ্যা, স্পন্সর ব্যানারের জায়গা
- চ্যাট সংরক্ষণ হয় না — চ্যাট শেষ মানেই মেসেজ শেষ

## Local run
```bash
npm install
npm start          # http://localhost:3000
PORT=8080 npm start
```

## Free deploy — Render (recommended to start)
1. Push this folder to a **private** GitHub repo.
2. Go to https://render.com → sign up with GitHub (free).
3. **New → Web Service** → select the repo.
4. Settings: Runtime **Node**, Build command `npm install`, Start command `npm start`.
5. Instance type: **Free**. Click **Create Web Service**.
6. Render gives a URL like `https://ochena-adda.onrender.com` — live!
   - Note: free instance sleeps after ~15 min idle; first visitor waits ~30–60s.
   - `PORT` is provided by Render automatically — no config needed.

## Free deploy — Railway (alternative)
1. https://railway.app → sign up with GitHub.
2. **New Project → Deploy from GitHub repo** → select repo.
3. Railway auto-detects Node, runs `npm start`, sets `PORT`. 
4. Settings → Networking → **Generate Domain** for a public URL.
   - Free trial credit is limited; after that a small paid plan is needed.

## Custom domain (later, when ready)
1. Buy a domain (e.g. from Spaceship / Namecheap) — owner's own step, own payment.
2. Render: Settings → Custom Domains → add domain → copy the CNAME record
   into the domain registrar's DNS. HTTPS is automatic.
3. Pick an **original** name — do not copy another site's brand name
   (trademark/complaint risk, domain can be taken away).

## Scaling notes (when traffic grows)
- In-memory queue = **one server instance only**. For thousands of concurrent
  users move to a VPS (2 GB RAM ≈ $5–6/mo to start, e.g. Hetzner/Contabo)
  and run with PM2 + Nginx, or add Redis adapter for multiple instances.
- Add Cloudflare (free) in front for DDoS protection once public.
- Moderation: keep the report/ban system; consider a word-list update routine.

## Env
| Var  | Default | Meaning              |
|------|---------|----------------------|
| PORT | 3000    | HTTP port (host sets it) |
