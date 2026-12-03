export const vaultPartSize = 3 * 1024 * 1024;
export const vaultSizeLimit = 64 * 1024 * 1024;
export const vaultPartCount = Math.ceil(vaultSizeLimit / vaultPartSize);
