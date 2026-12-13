// PM2 config for the manual server kit. Two workers in cluster mode: `pm2 reload` restarts them one at
// a time, so the site stays up during updates. Only worker 0 runs the sync/push scheduler (server.js).
// All other settings come from /var/www/iposaathi/shared/.env (linked into each release as .env).
const fs = require('fs');
const path = require('path');

const base = '/var/www/iposaathi';
let release = 'unknown';
try { release = path.basename(fs.realpathSync(`${base}/current`)); } catch {}

module.exports = {
  apps: [{
    name: 'iposaathi',
    cwd: `${base}/current`,
    script: 'server.js',
    exec_mode: 'cluster',
    instances: 2,
    env: { NODE_ENV: 'production', RELEASE: release },
    listen_timeout: 20000,
    kill_timeout: 10000,
    max_memory_restart: '500M',
    out_file: '/var/log/iposaathi/app.out.log',
    error_file: '/var/log/iposaathi/app.err.log',
    merge_logs: true,
    time: true,
  }],
};
