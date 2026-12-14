// An Azure Blob service SAS to read one blob (version 2021-12-02), written as a manifest's files.link
// expression (D326): the content request's URL with the SAS in its query, readable for
// request.seconds, the account key never in it. The fields are the Shared Key expression's
// (azureSharedKey.fixture.ts). The resource is /blob/<account>/<container>/<blob>: a path that
// already starts with the account (Azurite's) is taken as it is. Checked against Azurite
// (tests/services/siloFilesStores.test.ts).

export const AZURE_SAS = [
  'cel.bind(expiry, rfc3339(now + duration(string(request.seconds) + "s")).substring(0, 19) + "Z",',
  ' cel.bind(version, "2021-12-02",',
  ' cel.bind(resource, request.path.startsWith("/" + public.account + "/") ? "/blob" + request.path : "/blob/" + public.account + request.path,',
  ' cel.bind(signed, "r\\n" + "\\n" + expiry + "\\n" + resource + "\\n" + "\\n" + "\\n" + "\\n" + version + "\\n" + "b\\n"',
  '   + "\\n" + "\\n" + "\\n" + "\\n" + "\\n" + "\\n",',
  ' {"query": {',
  '   "sv": version, "sr": "b", "sp": "r", "se": expiry,',
  '   "sig": base64(hmac_sha256(base64_decode(secret.account_key), signed))',
  ' }}))))',
].join('\n');
