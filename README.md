# IPO Saathi

Indian IPO tracker PWA with a back office (zero-dependency Node.js 22, PostgreSQL).

- `server.js` – HTTP server; `lib/` – server modules; `public/` – PWA; `crm/` – back office
- `db/migrations/` – SQL migrations (`npm run migrate`)
- `env.template` – names of required settings (real values live only on the server)
- `deploy/manual/` – server install, deploy, rollback and backup scripts (see `deploy/manual/README.md`)

Run locally: copy `env.template` to `.env.local`, fill in dev values, then `npm start`.
