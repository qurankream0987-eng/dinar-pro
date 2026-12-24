/** The direct way failed once on this page, so the next files do not wait for it again. */
let directBlocked = false;

/**
 * Sends a file to its signed URL. When the browser cannot reach the storage at all (no answer, not a
 * refusal), the same file goes through this site's own server, to the same signed URL.
 */
export async function putFile(uploadURL: string, file: File): Promise<Response> {
  const headers = { "Content-Type": file.type };
  if (!directBlocked) {
    try {
      return await fetch(uploadURL, { method: "PUT", headers, body: file, credentials: "omit" });
    } catch { /* blocked or unreachable: the server's way follows */ }
  }
  const response = await fetch("/api/account/uploads", { method: "PUT", headers: { ...headers, "X-Upload-Url": uploadURL }, body: file, credentials: "include" });
  if (response.ok) directBlocked = true;
  return response;
}
