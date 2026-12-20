'use strict';
/*
 * Usage: node scripts/hash-password.js "the-password"
 * Prints a scrypt$<saltHex>$<hashHex> value for APP_USERS_JSON.
 * Prefer passing the password via an environment variable to keep it out of shell history:
 *   PW='...' node scripts/hash-password.js
 */
const crypto = require('node:crypto');

const password = process.env.PW || process.argv[2];
if (!password) {
  console.error('Usage: PW="..." node scripts/hash-password.js   (or pass the password as an argument)');
  process.exit(1);
}
const salt = crypto.randomBytes(16);
const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
console.log(`scrypt$${salt.toString('hex')}$${hash.toString('hex')}`);
