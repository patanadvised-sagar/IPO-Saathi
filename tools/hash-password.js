// Makes the ADMIN_PASSWORD_HASH value (scrypt$N$r$p$salt$hash) for the owner to put in .env.
// Usage: node tools/hash-password.js            (prompts; input is not echoed on a terminal)
//        printf '%s' "$PW" | node tools/hash-password.js   (reads stdin when piped)
// The password is never written anywhere; only the hash is printed.
import { hashPassword } from '../lib/auth.js';

const MIN_LENGTH = 12;

function readHidden(prompt) {
  return new Promise((resolve, reject) => {
    const { stdin, stderr } = process;
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const done = (err) => { stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); stderr.write('\n'); if (err) reject(err); else resolve(value); };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') return done();
        if (ch === '\u0003') return done(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readPiped() {
  let s = '';
  for await (const chunk of process.stdin) s += chunk;
  return s.replace(/\r?\n$/, '');
}

try {
  let pw;
  if (process.stdin.isTTY) {
    pw = await readHidden('Admin password: ');
    const again = await readHidden('Repeat password: ');
    if (pw !== again) throw new Error('The two passwords do not match.');
  } else {
    pw = await readPiped();
  }
  if (pw.length < MIN_LENGTH) throw new Error(`Use at least ${MIN_LENGTH} characters.`);
  process.stdout.write(`${await hashPassword(pw)}\n`);
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
