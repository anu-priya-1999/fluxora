import { describe, expect, test } from "vitest";
import { redactForLog } from "./redact.ts";

describe("redactForLog (Step 75)", () => {
  test("redacts PEM private keys, Bearer tokens, JWTs, GitHub tokens, Anthropic keys, and DB passwords", () => {
    const sample = [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----",
      "Authorization: Bearer super-secret-bearer-token",
      "jwt=eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJmbHV4b3JhIn0.sig123",
      "ghs_1234567890abcdef ghp_abcdef123456 gho_123456 ghu_123456 ghr_123456",
      "ANTHROPIC_API_KEY=sk-ant-api03-secretkey123",
      "DATABASE_URL=postgresql://fluxora_worker:s3cr3tPass@localhost:5432/fluxora_dev",
    ].join(" | ");

    const redacted = redactForLog(sample);
    expect(redacted).not.toContain("MIIEowIBAAKCAQEA");
    expect(redacted).not.toContain("super-secret-bearer-token");
    expect(redacted).not.toContain("sig123");
    expect(redacted).not.toContain("ghs_1234567890abcdef");
    expect(redacted).not.toContain("ghp_abcdef123456");
    expect(redacted).not.toContain("sk-ant-api03-secretkey123");
    expect(redacted).not.toContain("s3cr3tPass");
    expect(redacted).toContain("[redacted private key]");
    expect(redacted).toContain("Bearer [redacted]");
    expect(redacted).toContain("[redacted jwt]");
    expect(redacted).toContain("[redacted token]");
    expect(redacted).toContain("[redacted api key]");
    expect(redacted).toContain("postgresql://fluxora_worker:[redacted]@localhost:5432/fluxora_dev");
  });
});
