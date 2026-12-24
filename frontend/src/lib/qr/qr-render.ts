/**
 * QR rendering for safety-number verification (feature 2026-12-23).
 *
 * Lazy-loaded by design: `qrcode-generator` (~3 KB gzipped, zero deps) is
 * imported only when a verification dialog actually renders a QR code, so
 * the initial JS budget (204 KB cap, worklog iter70) is unaffected.
 *
 * The scannable fingerprint is ARBITRARY BINARY data (74 bytes, high bytes
 * included), so the encoder runs in byte mode: each byte becomes one
 * charCode of a latin1 string (qrcode-generator's byte-mode input form).
 */

/** A QR module matrix: `matrix[row][col] === true` → dark module. */
export interface QrMatrix {
  modules: boolean[][];
  count: number;
}

/**
 * Build the QR module matrix for arbitrary bytes (ECC level M, smallest
 * fitting version — the encoder picks it automatically for type 0).
 */
export async function buildQrMatrix(bytes: Uint8Array): Promise<QrMatrix> {
  const { default: qrcode } = await import('qrcode-generator');

  // qrcode-generator's byte mode expects a string where each charCode is
  // one byte (latin1). A Uint8Array input throws ("s.charCodeAt is not a
  // function", v2.0.4), so convert first.
  let latin1 = '';
  for (const b of bytes) latin1 += String.fromCharCode(b);

  const qr = qrcode(0, 'M');
  qr.addData(latin1, 'Byte');
  qr.make();

  const count = qr.getModuleCount();
  const modules: boolean[][] = [];
  for (let row = 0; row < count; row++) {
    const rowModules: boolean[] = [];
    for (let col = 0; col < count; col++) {
      rowModules.push(qr.isDark(row, col));
    }
    modules.push(rowModules);
  }
  return { modules, count };
}
