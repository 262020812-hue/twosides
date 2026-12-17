import crypto from "node:crypto";

/**
 * Password hashing (scrypt, no external dependency).
 * Format: scrypt$N$r$p$saltHex$hashHex
 */
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 64;

export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(password, salt, KEYLEN, { N, r: R, p: P }, (err, derived) => {
      if (err) return reject(err);
      resolve(`scrypt$${N}$${R}$${P}$${salt.toString("hex")}$${derived.toString("hex")}`);
    });
  });
}

export function verifyPassword(password: string, stored: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return resolve(false);
    const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    crypto.scrypt(
      password,
      salt,
      expected.length,
      { N: parseInt(nStr, 10), r: parseInt(rStr, 10), p: parseInt(pStr, 10) },
      (err, derived) => {
        if (err) return resolve(false);
        resolve(derived.length === expected.length && crypto.timingSafeEqual(derived, expected));
      }
    );
  });
}

/** Constant-time dummy hash to equalize login timing when user doesn't exist. */
export const DUMMY_PASSWORD_HASH = (() => {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync("dummy-password-for-timing", salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("hex")}$${derived.toString("hex")}`;
})();
