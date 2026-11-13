const SHA512_HEX = /^[0-9a-f]{128}$/;

/** tarball 원본 바이트의 SHA-512(hex)로 R2 객체 키를 만든다 (§3.1). */
export function blobKeyForSha512(hex: string): string {
  if (!SHA512_HEX.test(hex)) {
    throw new TypeError("expected a lowercase hex SHA-512 digest");
  }
  return `blobs/sha512/${hex}.tgz`;
}
