export function otpauthUrl(email: string, secret: string): string {
  const label = encodeURIComponent(`MESPA:${email}`)
  const parameters = new URLSearchParams({ secret, issuer: 'MESPA', algorithm: 'SHA1', digits: '6', period: '30' })
  return `otpauth://totp/${label}?${parameters.toString()}`
}
