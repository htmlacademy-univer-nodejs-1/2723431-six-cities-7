export function normalizeEmail(email: string): string {
  const separator = email.lastIndexOf('@');
  return `${email.slice(0, separator)}@${email.slice(separator + 1).toLowerCase()}`;
}
