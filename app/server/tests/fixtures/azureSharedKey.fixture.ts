// Azure Storage's Shared Key authorisation (Blob service, version 2021-12-02), written as a manifest's
// expression signing strategy (D326): connections are data, so an Azure container is reached by a
// manifest, not by code. The public fields name the storage account; the secret field is its key
// (base64, as Azure shows it). The string signed is Azure's: the verb, the content length and type,
// the Range header, the x-ms- headers in order and the resource, the account first.
//
// The x-ms- headers a request may carry are this manifest's own (x-ms-blob-type on a put), so they
// are written in their sorted order here; so are the query parameters a request may carry (blockid,
// comp, prefix, restype). Checked against Azurite (tests/services/siloFilesStores.test.ts).

export const AZURE_SHARED_KEY = [
  'cel.bind(date, http_date(now),',
  ' cel.bind(version, "2021-12-02",',
  ' cel.bind(headers, ("x-ms-blob-type" in request.headers ? "x-ms-blob-type:" + request.headers["x-ms-blob-type"] + "\\n" : "")',
  '   + "x-ms-date:" + date + "\\n" + "x-ms-version:" + version,',
  ' cel.bind(resource, "/" + public.account + request.path',
  '   + ("blockid" in request.query ? "\\nblockid:" + request.query["blockid"] : "")',
  '   + ("comp" in request.query ? "\\ncomp:" + request.query["comp"] : "")',
  '   + ("prefix" in request.query ? "\\nprefix:" + request.query["prefix"] : "")',
  '   + ("restype" in request.query ? "\\nrestype:" + request.query["restype"] : ""),',
  ' cel.bind(signed, request.method + "\\n" + "\\n" + "\\n"',
  '   + (request.body_length == 0 ? "" : string(request.body_length)) + "\\n" + "\\n" + request.content_type + "\\n" + "\\n"',
  '   + "\\n" + "\\n" + "\\n" + "\\n" + ("range" in request.headers ? request.headers["range"] : "") + "\\n" + headers + "\\n" + resource,',
  ' {"headers": {',
  '   "x-ms-date": date, "x-ms-version": version,',
  '   "authorization": "SharedKey " + public.account + ":" + base64(hmac_sha256(base64_decode(secret.account_key), signed))',
  ' }})))))',
].join('\n');
