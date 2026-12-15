import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const ALGORITHM = "aes-256-gcm";
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const PREFIX = "enc:v1:";
const HEX_KEY_RE = new RegExp(`^[0-9a-fA-F]{${KEY_LENGTH * 2}}$`);

function parseKeyHex(raw: string): Buffer {
  const hex = raw.trim();
  if (!HEX_KEY_RE.test(hex)) {
    throw new Error("Corrupted secret key file: invalid key format or length");
  }
  const buf = Buffer.from(hex, "hex");
  if (buf.length !== KEY_LENGTH) {
    throw new Error("Corrupted secret key file: invalid key length");
  }
  return buf;
}

export class SecretBox {
  private keyPromise: Promise<Buffer> | null = null;
  private readonly keyPath: string;

  constructor(dataDir: string) {
    this.keyPath = join(dataDir, ".secret.key");
  }

  private async getKey(): Promise<Buffer> {
    if (!this.keyPromise) {
      const promise = this.loadOrCreateKey().catch((error) => {
        if (this.keyPromise === promise) {
          this.keyPromise = null;
        }
        throw error;
      });
      this.keyPromise = promise;
    }
    return this.keyPromise;
  }

  private async readExistingKey(): Promise<Buffer> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const raw = await readFile(this.keyPath, "utf8");
      if (raw.length > 0 || attempt === 3) {
        return parseKeyHex(raw);
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw new Error("Corrupted secret key file: invalid key format or length");
  }

  private async loadOrCreateKey(): Promise<Buffer> {
    await mkdir(dirname(this.keyPath), { recursive: true, mode: 0o700 });
    try {
      return await this.readExistingKey();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code !== "ENOENT") {
        throw error;
      }
    }

    const key = randomBytes(KEY_LENGTH);
    try {
      await writeFile(this.keyPath, key.toString("hex"), {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      await chmod(this.keyPath, 0o600).catch(() => {});
      return key;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") {
        return await this.readExistingKey();
      }
      throw error;
    }
  }

  async encrypt(plaintext: string): Promise<string> {
    if (!plaintext) return "";
    const key = await this.getKey();
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  }

  async decrypt(ciphertext: string): Promise<string> {
    if (!ciphertext) return "";
    if (!ciphertext.startsWith(PREFIX)) {
      return ciphertext;
    }
    const parts = ciphertext.slice(PREFIX.length).split(":");
    if (parts.length !== 3) {
      throw new Error("Corrupted credential payload");
    }
    const key = await this.getKey();
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const encrypted = Buffer.from(parts[2], "base64");
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString("utf8");
  }
}
