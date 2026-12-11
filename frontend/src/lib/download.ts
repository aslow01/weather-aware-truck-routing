/**
 * Save text as a file without a server: a Blob, a temporary link, then the object URL is released.
 * `bom` puts a UTF-8 byte-order mark in front so spreadsheets open accented place names correctly.
 * Browser only (not covered by unit tests; the e2e suite downloads each file).
 */
export function downloadText(filename: string, mime: string, text: string, bom = false): void {
  const blob = new Blob(bom ? ["﻿", text] : [text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
