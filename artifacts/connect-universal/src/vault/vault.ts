/**
 * Secret vault.
 *
 * AES-256-GCM, one key derived from CONNECT_VAULT_KEY (base64url, 32 bytes). Every ciphertext is
 * bound to its connection id and secret kind through the AEAD associated data, so a row copied
 * from connection A cannot be opened as connection B.
 *
 * A secret is written once, read only inside the execution adapter, and never returned by any
 * route, model tool or log line. Rotation and revocation both destroy the old ciphertext.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { ConnectError } from "../core/errors";
import { fingerprint } from "../core/digest";

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";

export class Vault {
  private constructor(private readonly key: Buffer) {}

  static fromKey(raw: Buffer): Vault {
    if (raw.length !== 32) throw new ConnectError("VAULT_UNAVAILABLE", "مفتاح الخزنة يجب أن يكون 32 بايت");
    return new Vault(raw);
  }

  /**
   * Production must supply CONNECT_VAULT_KEY. The fallback derives a key from a development
   * passphrase so local runs work, and is refused unless CONNECT_ALLOW_DEV_VAULT=1.
   */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): Vault {
    const configured = env.CONNECT_VAULT_KEY;
    if (configured) {
      const raw = Buffer.from(configured, "base64url");
      if (raw.length !== 32) throw new ConnectError("VAULT_UNAVAILABLE", "CONNECT_VAULT_KEY غير صالح (32 بايت base64url)");
      return new Vault(raw);
    }
    if (env.NODE_ENV === "production" || env.CONNECT_ALLOW_DEV_VAULT !== "1") {
      throw new ConnectError("VAULT_UNAVAILABLE", "CONNECT_VAULT_KEY مطلوب لتشغيل الخزنة");
    }
    return new Vault(scryptSync("jassim-connect-development-only", "jassim-connect", 32));
  }

  seal(plaintext: string, aad: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
  }

  open(sealed: string, aad: string): string {
    const parts = sealed.split(".");
    if (parts.length !== 4 || parts[0] !== VERSION) {
      throw new ConnectError("VAULT_UNAVAILABLE", "صيغة سر مشفَّر غير معروفة");
    }
    const [, iv, tag, payload] = parts as [string, string, string, string];
    try {
      const decipher = createDecipheriv(ALGORITHM, this.key, Buffer.from(iv, "base64url"));
      decipher.setAAD(Buffer.from(aad, "utf8"));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([decipher.update(Buffer.from(payload, "base64url")), decipher.final()]).toString("utf8");
    } catch {
      // Wrong key or wrong connection: indistinguishable on purpose.
      throw new ConnectError("VAULT_UNAVAILABLE", "تعذّر فك تشفير السر لهذا الاتصال");
    }
  }

  /** Public, non-reversible identifier the owner may see. */
  static fingerprintOf(secret: string): string {
    return fingerprint(secret);
  }
}

export function aadFor(connectionId: string, kind: string): string {
  return `${connectionId}:${kind}`;
}
