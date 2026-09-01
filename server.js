// Entry-point shim. The server itself is server.ts, which Node runs natively.
//
// It exists so `node server.js` keeps working from the Procfile, the Dockerfile
// and pm2 — and, importantly, so the SAME Procfile line drives both A/B
// containers while the control side still ships a JavaScript server.
import './server/server.ts';
