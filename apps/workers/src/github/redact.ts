/** Removes bearer tokens, JWTs, GitHub/Anthropic tokens, DB passwords, and PEM private keys from log text. */
export function redactForLog(message: string): string {
  return message
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[redacted private key]",
    )
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[redacted jwt]",
    )
    .replace(/\bgh[psour]_[A-Za-z0-9_]+\b/g, "[redacted token]")
    .replace(/\bsk-ant-[A-Za-z0-9_-]+\b/g, "[redacted api key]")
    .replace(/(postgres(?:ql)?:\/\/[^:\s]+:)[^@\s]+(@)/gi, "$1[redacted]$2");
}
