/** Explicit verification controls. Redaction also hides ambiguous fields that must never receive an OTP. */
export const oneTimeCodeSelectors = [
  'input[autocomplete~="one-time-code"]',
  'input[name="otp" i]',
  'input[name="totp" i]',
  'input[name="verificationCode" i]',
  'input[name="verification_code" i]',
  'input[id="otp" i]',
  'input[id="totp" i]',
  'input[aria-label*="verification code" i]',
  'input[aria-label*="authenticator code" i]',
]
